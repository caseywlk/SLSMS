const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { buildFloorPlanSeats } = require('./floorPlan');

const defaults = {
  session_duration_minutes: '120',
  arrival_window_minutes: '15',
  release_warning_minutes: '5',
  session_warning_minutes: '15',
  extension_window_minutes: '10',
  camera_absence_minutes: '10',
  away_minutes_quiet: '20',
  away_minutes_some: '15',
  away_minutes_busy: '10',
  library_networks: '',
  session_min_minutes: '60',
  session_max_minutes: '240',
  library_open: '07:00',
  // Sundays the library opens later (closing time is the same every day).
  library_open_sunday: '13:00',
  library_close: '22:00',
  allow_weekend_bookings: 'true',
  notifications_enabled: 'true'
};

// MUBAS library survey (40 students), "What time of day do you usually visit the library?": morning 8-12 21 (53%),
// afternoon 12-17 16 (40%), evening after 17 10 (25%). Collected data, so fixed here rather than a setting.
// Used for busy times until there is a week of real bookings; after that real use takes over.
const SURVEY_BUSY_HOURS = {"7":0,"8":53,"9":53,"10":53,"11":53,"12":40,"13":40,"14":40,"15":40,"16":40,"17":25,"18":25,"19":25,"20":25,"21":25,"22":25,"23":25};

const portalRole = (role) => ({ admin: 'admin', staff: 'librarian', librarian: 'librarian' }[String(role).toLowerCase()] || 'student');
const minutes = (value, fallback) => Math.max(1, Number.parseInt(value, 10) || fallback);

async function settings() {
  const [rows] = await db.query('SELECT setting_key, setting_value FROM system_settings');
  return rows.reduce((result, row) => ({ ...result, [row.setting_key]: row.setting_value }), { ...defaults });
}

function bookingRules(config) {
  return {
    sessionDuration: minutes(config.session_duration_minutes, 120),
    arrivalWindow: minutes(config.arrival_window_minutes, 15),
    releaseWarning: minutes(config.release_warning_minutes, 10),
    // The "almost free" window: the seat can be reserved next by another student.
    sessionWarning: minutes(config.session_warning_minutes, 15),
    // In the final minutes of a session with nobody queued, the student may add time up to this total.
    extensionWindow: minutes(config.extension_window_minutes, 10),

    // How long a checked-in student may be away from their seat before the camera check flags it.
    cameraAbsence: minutes(config.camera_absence_minutes, 10),
    // Time a checked-in student may be away (camera sees nobody) before the session ends: longer when nobody else wants the seat.
    awayQuiet: minutes(config.away_minutes_quiet, 20),
    awaySome: minutes(config.away_minutes_some, 15),
    awayBusy: minutes(config.away_minutes_busy, 10),
    // Networks (IP prefixes or CIDR ranges) a phone must be on to check in by QR at a seat without a camera. Empty: any network.
    libraryNetworks: String(config.library_networks || '').trim(),
    // Popularity-ranked session limits: most wanted seats get sessionMin, least wanted sessionMax.
    sessionMin: minutes(config.session_min_minutes, 60),
    sessionMax: minutes(config.session_max_minutes, 240),
    shareWindow: minutes(config.session_max_minutes, 240),
    highDemandThreshold: HIGH_DEMAND,
    lowDemandThreshold: LOW_DEMAND,
    libraryOpen: String(config.library_open || '07:00').slice(0, 5),
    libraryOpenSunday: String(config.library_open_sunday || config.library_open || '07:00').slice(0, 5),
    libraryClose: String(config.library_close || '22:00').slice(0, 5)
  };
}

// A reservation starting within this many minutes (the almost-free window, when check-in opens) already holds its seat:
// the next student in line, or an advance booking about to begin. Constant SQL, read from settings.
const QUEUE_WINDOW_SQL = "(SELECT COALESCE(MAX(CAST(setting_value AS UNSIGNED)), 15) FROM system_settings WHERE setting_key = 'session_warning_minutes')";

// Labels only ("usually busy/quiet"): seats in use at least this share of the time count as busy, below LOW_DEMAND as quiet.
const HIGH_DEMAND = 0.7;
const LOW_DEMAND = 0.3;
// Demand profiles look back this many days; each weekday appears DEMAND_LOOKBACK_DAYS / 7 times.
const DEMAND_LOOKBACK_DAYS = 28;
// Until the library has this many days of completed bookings, demand is unknown and everyone gets the default limit.
const DEMAND_MIN_DAYS = 7;
const FEEDBACK_LOOKBACK_DAYS = 90;
// Fixed list of hours 0-23 as a derived table (a constant, not user input).
const HOURS_SQL = Array.from({ length: 24 }, (_, hour) => `SELECT ${hour} AS n`).join(' UNION ALL ');

// Advance bookings: today or tomorrow, during library hours, starting every 15 minutes - the same
// granularity as the 15-minute check-in window, so finer start times would make no practical difference.
const SLOT_PATTERN = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::00)?$/;
function parseSlot(value) {
  const match = SLOT_PATTERN.exec(String(value || '').trim());
  return match ? { date: match[1], time: `${match[2]}:${match[3]}`, sql: `${match[1]} ${match[2]}:${match[3]}:00` } : null;
}

async function validateAdvanceSlot(connection, value, rules) {
  const slot = parseSlot(value);
  if (!slot) throw Object.assign(new Error('Choose a valid time slot.'), { status: 400 });
  if (!['00', '15', '30', '45'].includes(slot.time.slice(3))) throw Object.assign(new Error('Bookings start every 15 minutes (:00, :15, :30 or :45).'), { status: 400 });
  const [[clock]] = await connection.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS now, DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today, DATE_FORMAT(CURDATE() + INTERVAL 1 DAY, '%Y-%m-%d') AS tomorrow");
  if (![clock.today, clock.tomorrow].includes(slot.date)) throw Object.assign(new Error('You can book for today or tomorrow only.'), { status: 400 });
  if (slot.sql < clock.now) throw Object.assign(new Error('That time has already passed. Choose a later slot.'), { status: 400 });
  const latestStart = minutesToTime(Math.min(closingMinutes(rules) - MIN_BOOKING_MINUTES, 24 * 60 - DURATION_STEP_MINUTES));
  const opens = openingTime(rules, slot.date);
  if (slot.time < opens || slot.time > latestStart) throw Object.assign(new Error(`Choose a time between ${opens} and ${latestStart}${opens !== rules.libraryOpen ? ' (later opening on Sundays)' : ''}, while the library is open.`), { status: 400 });
  return slot.sql;
}

// Students choose how long they need: at least 30 minutes, in 15-minute steps, up to the seat's limit.
const MIN_BOOKING_MINUTES = 30;
const DURATION_STEP_MINUTES = 15;
const durationText = (total) => [Math.floor(total / 60) ? `${Math.floor(total / 60)} h` : '', total % 60 ? `${total % 60} min` : ''].filter(Boolean).join(' ');

const timeToMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
// Minutes after the start of the day when the library closes. Closing at or before opening (00:00) means after midnight.
const closingMinutes = (rules) => {
  const close = timeToMinutes(rules.libraryClose);
  return close <= timeToMinutes(rules.libraryOpen) ? close + 24 * 60 : close;
};
// Opening time on a date ("YYYY-MM-DD"): later on Sundays.
const isSunday = (date) => new Date(`${String(date).slice(0, 10)}T12:00:00Z`).getUTCDay() === 0;
const openingTime = (rules, date) => (isSunday(date) ? rules.libraryOpenSunday : rules.libraryOpen);
const previousDate = (date) => new Date(new Date(`${String(date).slice(0, 10)}T12:00:00Z`).getTime() - 864e5).toISOString().slice(0, 10);

// Minutes from a moment ("YYYY-MM-DD HH:MM") until the library closes; 0 when the library is closed then.
function minutesUntilClose(rules, dateTime) {
  const [date, time] = String(dateTime).split(/[ T]/);
  const close = closingMinutes(rules);
  let at = timeToMinutes(time);
  let day = date;
  // Just after midnight still belongs to the previous day when the library closes after midnight.
  if (close > 24 * 60 && at < close - 24 * 60) {
    at += 24 * 60;
    day = previousDate(date);
  }
  const open = timeToMinutes(openingTime(rules, day));
  return at < open || at >= close ? 0 : close - at;
}
const minutesToTime = (total) => `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;

async function demandProfileReady(connection = db) {
  const [[row]] = await connection.query("SELECT setting_value AS days FROM system_settings WHERE setting_key = 'demand_profile_days'");
  return Number(row?.days || 0) >= DEMAND_MIN_DAYS;
}

// Session limit from the seat's popularity ranking (worked out daily in refreshDemandProfiles):
// the most wanted seats at that weekday and hour get the shortest sessions, the least wanted the longest,
// on a sliding scale between session_min_minutes (1 h) and session_max_minutes (4 h).
const roundToStep = (value) => Math.round(value / DURATION_STEP_MINUTES) * DURATION_STEP_MINUTES;
async function sessionLimitFor(connection, seatId, at, rules) {
  // Until there is a week of real bookings nothing is known about any seat, so every seat gets the longest session.
  if (!await demandProfileReady(connection)) return { minutes: rules.sessionMax, topPercent: null, reason: 'default' };
  const [[profile]] = await connection.query('SELECT session_limit_minutes, popularity_rank, popularity_score FROM seat_demand_profile WHERE seat_id = ? AND day_of_week = DAYOFWEEK(?) - 1 AND hour_of_day = HOUR(?)', [seatId, at, at]);
  if (!profile || profile.session_limit_minutes === null) return { minutes: rules.sessionMax, topPercent: null, reason: 'quiet' };
  const minutes = Number(profile.session_limit_minutes);
  const topPercent = Math.max(1, Math.round((1 - Number(profile.popularity_rank)) * 100));
  const reason = minutes <= rules.sessionMin + 45 ? 'popular' : minutes >= rules.sessionMax - 45 ? 'quiet' : 'moderate';
  return { minutes, topPercent, popularity: Number(profile.popularity_score), reason };
}

// Demand that never turns into a booking (seat already taken, or picked in "Find me a seat"), so popular seats stay visible.
async function recordDemandSignal(seatId, type) {
  try {
    await db.query('INSERT INTO seat_demand_signals (seat_id, signal_type) VALUES (?, ?)', [seatId, type]);
  } catch (error) {
    console.error('Could not record demand signal:', error.message);
  }
}

// Rebuilds seat_demand_profile from completed bookings and seat feedback (run daily).
// demand_score: share of the last 4 weeks (or fewer, while history is shorter) in which the seat was in use at that weekday and hour.
// sentiment_score: average of rating (scaled 0-1, weight 0.7) and would-return (weight 0.3) over 90 days.
async function refreshDemandProfiles() {
  const rules = bookingRules(await settings());
  const openHour = Math.floor(timeToMinutes(rules.libraryOpen) / 60);
  const closeHour = Math.min(24, Math.ceil(closingMinutes(rules) / 60));
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    // Average over the weeks of history the library actually has (up to 4), so a new library with one week of data is not under-counted.
    const [[history]] = await connection.query("SELECT COUNT(DISTINCT DATE(session_start)) AS days, DATEDIFF(CURDATE(), MIN(DATE(session_start))) AS span FROM bookings WHERE status = 'completed' AND session_start >= CURDATE() - INTERVAL ? DAY", [DEMAND_LOOKBACK_DAYS]);
    const weeks = Math.min(DEMAND_LOOKBACK_DAYS / 7, Math.max(1, Math.ceil(Number(history.span || 0) / 7)));
    await connection.query('DELETE FROM seat_demand_profile');
    await connection.query(`INSERT INTO seat_demand_profile (seat_id, day_of_week, hour_of_day, demand_score, sentiment_score, sample_count) SELECT s.seat_id, d.n, h.n, 0, 0, 0 FROM seats s JOIN (${HOURS_SQL}) d ON d.n <= 6 JOIN (${HOURS_SQL}) h ON h.n >= ? AND h.n < ? WHERE s.is_enabled = 1`, [openHour, closeHour]);
    // The figures below are worked out once with INSERT ... SELECT and merged into the profile rows (fast even with
    // many thousands of bookings; an UPDATE joined to the same query re-ran it for every profile row).
    const openSeat = 'b.seat_id IN (SELECT seat_id FROM seats WHERE is_enabled = 1)';
    // Hours a booking touches, counted from check-in to check-out (or the end of the session).
    const sessionHours = (extraMinutes) => `FROM bookings b
        LEFT JOIN (SELECT booking_id, MAX(checkout_time) AS checkout_time FROM checkins GROUP BY booking_id) c ON c.booking_id = b.booking_id
        JOIN (${HOURS_SQL}) h ON h.n >= ${Number(openHour)} AND h.n < ${Number(closeHour)}
          AND b.session_start < TIMESTAMP(DATE(b.session_start), MAKETIME(h.n, 0, 0)) + INTERVAL ${Number(extraMinutes)} MINUTE
          AND COALESCE(c.checkout_time, b.session_end) > TIMESTAMP(DATE(b.session_start), MAKETIME(h.n, 0, 0))
        WHERE b.status = 'completed' AND b.session_start >= CURDATE() - INTERVAL ${DEMAND_LOOKBACK_DAYS} DAY AND ${openSeat}
        GROUP BY b.seat_id, dow, hr`;
    await connection.query(`INSERT INTO seat_demand_profile (seat_id, day_of_week, hour_of_day, demand_score, sample_count)
      SELECT seat_id, dow, hr, LEAST(1, days_used / ?), samples FROM (
        SELECT b.seat_id, DAYOFWEEK(b.session_start) - 1 AS dow, h.n AS hr, COUNT(DISTINCT DATE(b.session_start)) AS days_used, COUNT(*) AS samples
        ${sessionHours(60)}
      ) x
      ON DUPLICATE KEY UPDATE demand_score = VALUES(demand_score), sample_count = VALUES(sample_count)`, [weeks]);
    await connection.query(`INSERT INTO seat_demand_profile (seat_id, day_of_week, hour_of_day, expected_people)
      SELECT seat_id, dow, hr, bookings / ? FROM (
        SELECT b.seat_id, DAYOFWEEK(b.session_start) - 1 AS dow, h.n AS hr, COUNT(DISTINCT b.booking_id) AS bookings
        ${sessionHours(rules.sessionMax)}
      ) x
      ON DUPLICATE KEY UPDATE expected_people = VALUES(expected_people)`, [weeks]);
    // Rebook speed: how quickly the seat is taken again after a session ends (0 = not rebooked within 2 h, 1 = straight away).
    await connection.query(`INSERT INTO seat_demand_profile (seat_id, day_of_week, hour_of_day, rebook_score)
      SELECT x.seat_id, DAYOFWEEK(x.ended) - 1 AS dow, HOUR(x.ended) AS hr, AVG(1 - LEAST(COALESCE(x.gap, 120), 120) / 120) AS rebook
      FROM (
        SELECT b.seat_id, COALESCE(c.checkout_time, b.session_end) AS ended,
          TIMESTAMPDIFF(MINUTE, COALESCE(c.checkout_time, b.session_end), (
            SELECT MIN(n.session_start) FROM bookings n WHERE n.seat_id = b.seat_id AND n.booking_id <> b.booking_id AND n.status IN ('completed', 'active')
              AND n.session_start >= COALESCE(c.checkout_time, b.session_end) AND DATE(n.session_start) = DATE(b.session_start))) AS gap
        FROM bookings b
        LEFT JOIN (SELECT booking_id, MAX(checkout_time) AS checkout_time FROM checkins GROUP BY booking_id) c ON c.booking_id = b.booking_id
        WHERE b.status = 'completed' AND b.session_start >= CURDATE() - INTERVAL ? DAY AND ${openSeat}
      ) x WHERE HOUR(x.ended) >= ? AND HOUR(x.ended) < ? GROUP BY x.seat_id, dow, hr
      ON DUPLICATE KEY UPDATE rebook_score = VALUES(rebook_score)`, [DEMAND_LOOKBACK_DAYS, openHour, closeHour]);
    // Turned-away demand per week: refused booking attempts and "Find me a seat" picks.
    await connection.query(`UPDATE seat_demand_profile p JOIN (
        SELECT seat_id, DAYOFWEEK(created_at) - 1 AS dow, HOUR(created_at) AS hr, COUNT(*) / ? AS per_week
        FROM seat_demand_signals WHERE created_at >= CURDATE() - INTERVAL ? DAY GROUP BY seat_id, dow, hr
      ) t ON t.seat_id = p.seat_id AND t.dow = p.day_of_week AND t.hr = p.hour_of_day
      SET p.turned_away = t.per_week`, [weeks, DEMAND_LOOKBACK_DAYS]);
    await connection.query(`UPDATE seat_demand_profile p JOIN (
        SELECT seat_id, AVG((rating - 1) / 4 * 0.7 + would_return * 0.3) AS score
        FROM seat_feedback WHERE created_at >= NOW() - INTERVAL ? DAY GROUP BY seat_id
      ) f ON f.seat_id = p.seat_id
      SET p.sentiment_score = f.score`, [FEEDBACK_LOOKBACK_DAYS]);
    // Popularity = use (40%) + rebook speed (25%) + turned-away demand (20%, 3+ a week counts as full) + how much students like it (15%).
    await connection.query('UPDATE seat_demand_profile SET popularity_score = 0.4 * demand_score + 0.25 * rebook_score + 0.2 * LEAST(1, turned_away / 3) + 0.15 * sentiment_score');
    // Rank seats within each weekday and hour (0 = least wanted, 1 = most wanted), then slide from sessionMax down to sessionMin.
    // The rank is scaled by how strong demand really is (full effect at popularity >= 0.7), so a rarely used seat is never cut to 1 h just for ranking first.
    await connection.query(`UPDATE seat_demand_profile p JOIN (
        SELECT seat_id, day_of_week, hour_of_day, PERCENT_RANK() OVER (PARTITION BY day_of_week, hour_of_day ORDER BY popularity_score ASC) AS pr
        FROM seat_demand_profile
      ) r ON r.seat_id = p.seat_id AND r.day_of_week = p.day_of_week AND r.hour_of_day = p.hour_of_day
      SET p.popularity_rank = r.pr,
        p.session_limit_minutes = ROUND((? - r.pr * LEAST(1, p.popularity_score / 0.7) * (? - ?)) / 15) * 15`, [rules.sessionMax, rules.sessionMax, rules.sessionMin]);
    await connection.query("INSERT INTO system_settings (setting_key, setting_value) VALUES ('demand_profile_days', ?) ON DUPLICATE KEY UPDATE setting_value = ?", [String(history.days), String(history.days)]);
    await connection.commit();
    return { historyDays: Number(history.days), ready: Number(history.days) >= DEMAND_MIN_DAYS };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

// Asks the student to rate the seat once a session ends.
async function promptFeedback(connection, bookingId) {
  const [[row]] = await connection.query('SELECT b.user_id, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.booking_id = ?', [bookingId]);
  if (row) await notify(connection, row.user_id, bookingId, 'reminder', `How was seat ${row.seat_code}? Rate it from your dashboard to help other students find good seats.`);
}

// Derives a seat's status from its bookings: an active session keeps it occupied (or almost free),
// a waiting reservation keeps it booked, otherwise it is available.
async function syncSeatStatus(connection, seatId) {
  const [[seat]] = await connection.query('SELECT status FROM seats WHERE seat_id = ? FOR UPDATE', [seatId]);
  if (!seat || seat.status === 'out_of_service') return;
  // Advance bookings for later today or tomorrow do not hold the seat until their time starts.
  const [bookings] = await connection.query(`SELECT status FROM bookings WHERE seat_id = ? AND (status = 'active' OR (status = 'upcoming' AND COALESCE(hold_from, created_at) <= TIMESTAMPADD(MINUTE, ${QUEUE_WINDOW_SQL}, NOW())))`, [seatId]);
  const status = bookings.some((booking) => booking.status === 'active')
    ? (['occupied', 'almostfree'].includes(seat.status) ? seat.status : 'occupied')
    : bookings.length ? 'booked' : 'available';
  if (status !== seat.status) await connection.query('UPDATE seats SET status = ? WHERE seat_id = ?', [status, seatId]);
}

// A camera that has not reported for this long is treated as offline rather than as "seat empty".
const CAMERA_STALE_SECONDS = 180;
// Librarians can restore a session ended automatically (student away) for this long afterwards.
const RESTORE_MINUTES = 30;

// How many other people want a seat right now: reservations for it in the next 2 hours plus people turned away in the last hour.
const WANTING_SQL = (seatColumn) => `((SELECT COUNT(*) FROM bookings w WHERE w.seat_id = ${seatColumn} AND w.status = 'upcoming' AND COALESCE(w.hold_from, w.created_at) <= TIMESTAMPADD(MINUTE, 120, NOW())) + (SELECT COUNT(*) FROM seat_demand_signals g WHERE g.seat_id = ${seatColumn} AND g.signal_type = 'refused' AND g.created_at >= NOW() - INTERVAL 60 MINUTE))`;
function awayAllowance(wanting, rules) {
  const people = Number(wanting) || 0;
  return people >= 3 ? rules.awayBusy : people >= 1 ? rules.awaySome : rules.awayQuiet;
}

// True when the address is inside one of the configured library networks ("10.12.", "192.168.1.0/24", "41.70.5.9").
function onLibraryNetwork(ip, networks) {
  const ranges = String(networks || '').split(/[\s,;]+/).filter(Boolean);
  if (!ranges.length) return true;
  const address = String(ip || '').replace(/^::ffff:/, '');
  const toNumber = (value) => value.split('.').reduce((total, part) => total * 256 + Number(part), 0);
  return ranges.some((range) => {
    if (range.includes('/')) {
      const [base, bits] = range.split('/');
      if (!/^\d+\.\d+\.\d+\.\d+$/.test(address) || !/^\d+\.\d+\.\d+\.\d+$/.test(base)) return false;
      const mask = Number(bits) === 0 ? 0 : (0xffffffff << (32 - Number(bits))) >>> 0;
      return ((toNumber(address) & mask) >>> 0) === ((toNumber(base) & mask) >>> 0);
    }
    return address === range || (range.endsWith('.') || range.endsWith(':') ? address.startsWith(range) : false);
  });
}

// Checks that a student scanning a seat's QR code is really at the seat: the camera must see someone there,
// or, for seats no camera covers, the phone must be on the library network.
async function checkPresence(connection, seatId, ip, rules, { needCamera = true } = {}) {
  const [[camera]] = await connection.query('SELECT is_occupied, TIMESTAMPDIFF(SECOND, last_seen, NOW()) AS age FROM camera_seat_state WHERE seat_id = ?', [seatId]);
  if (needCamera && camera && Number(camera.age) <= CAMERA_STALE_SECONDS) {
    if (!Number(camera.is_occupied)) throw Object.assign(new Error('The camera at this seat cannot see anyone yet. Sit down at the seat and scan again.'), { status: 409 });
    return 'camera';
  }
  if (!onLibraryNetwork(ip, rules.libraryNetworks)) throw Object.assign(new Error('Connect your phone to the library Wi-Fi and scan again, or check in at the reception desk.'), { status: 403 });
  return rules.libraryNetworks ? 'network' : 'open';
}

const statusError = (message, status) => Object.assign(new Error(message), { status });

// Starts a reserved session (reception desk or the student's QR scan). Manages its own transaction.
async function checkInBooking({ bookingId, actorId, source = 'desk', studentId = null, ip = null }) {
  const rules = bookingRules(await settings());
  const arrivalLimit = rules.arrivalWindow + rules.releaseWarning;
  const connection = await db.getConnection();
  let committed = false;
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT b.*, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.booking_id = ? FOR UPDATE', [bookingId]);
    if (!rows.length || rows[0].status !== 'upcoming' || (studentId && Number(rows[0].user_id) !== Number(studentId))) throw statusError('This reservation cannot be checked in.', 400);
    const [inUse] = await connection.query("SELECT session_end FROM bookings WHERE seat_id = ? AND status = 'active' AND booking_id <> ? FOR UPDATE", [rows[0].seat_id, bookingId]);
    if (inUse.length) throw statusError(`${rows[0].seat_code} is still in use until ${String(inUse[0].session_end).slice(11, 16)}. ${source === 'qr' ? 'Wait until the current student leaves, then scan again.' : 'Check out the current student first.'}`, 409);
    const [[timing]] = await connection.query('SELECT DATE_FORMAT(COALESCE(hold_from, created_at), \'%H:%i\') AS starts_at, COALESCE(hold_from, created_at) > TIMESTAMPADD(MINUTE, ?, NOW()) AS too_early FROM bookings WHERE booking_id = ?', [rules.arrivalWindow, bookingId]);
    if (Number(timing.too_early)) throw statusError(`This booking starts at ${timing.starts_at}. Check-in opens ${rules.arrivalWindow} minutes before.`, 409);
    const how = source === 'qr' ? await checkPresence(connection, rows[0].seat_id, ip, rules) : 'desk';
    const [[clock]] = await connection.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS now");
    const limit = await sessionLimitFor(connection, rows[0].seat_id, clock.now, rules);
    const untilClose = minutesUntilClose(rules, clock.now);
    if (!untilClose) throw statusError(`The library is closed now (open ${openingTime(rules, clock.now)}–${rules.libraryClose} today).`, 409);
    const sessionMinutes = Math.min(Number(rows[0].requested_minutes) || limit.minutes, limit.minutes, untilClose);
    const [checkedIn] = await connection.query('UPDATE bookings SET status = \'active\', session_start = NOW(), session_limit_minutes = ?, session_end = LEAST(TIMESTAMPADD(MINUTE, ?, NOW()), CASE WHEN NOW() <= TIMESTAMPADD(MINUTE, ?, COALESCE(hold_from, created_at)) THEN TIMESTAMPADD(MINUTE, ?, NOW()) ELSE TIMESTAMPADD(MINUTE, ?, COALESCE(hold_from, created_at)) END) WHERE booking_id = ? AND status = \'upcoming\' AND TIMESTAMPADD(MINUTE, ?, COALESCE(hold_from, created_at)) > NOW()', [limit.minutes, untilClose, rules.arrivalWindow, sessionMinutes, sessionMinutes + rules.arrivalWindow, bookingId, arrivalLimit]);
    if (!checkedIn.affectedRows) {
      await connection.query("UPDATE bookings SET status = 'no-show' WHERE booking_id = ?", [bookingId]);
      await syncSeatStatus(connection, rows[0].seat_id);
      await notify(connection, rows[0].user_id, bookingId, 'release', `Your reservation for ${rows[0].seat_code} was released because the check-in window expired.`);
      await connection.commit();
      committed = true;
      throw statusError('The check-in window has expired; this seat has been released.', 409);
    }
    // Checking in at a new seat ends the student's previous session and hands that seat to whoever is next.
    const [previous] = await connection.query("SELECT b.booking_id, b.seat_id, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.user_id = ? AND b.status = 'active' AND b.booking_id <> ? FOR UPDATE", [rows[0].user_id, bookingId]);
    for (const old of previous) {
      await connection.query("UPDATE bookings SET status = 'completed' WHERE booking_id = ?", [old.booking_id]);
      await connection.query('UPDATE checkins SET checkout_time = NOW() WHERE booking_id = ? AND checkout_time IS NULL', [old.booking_id]);
      await syncSeatStatus(connection, old.seat_id);
      await notifyNextInQueue(connection, old.seat_id);
      await audit(connection, actorId, 'SEAT_MOVED', 'bookings', old.booking_id, `${old.seat_code} -> ${rows[0].seat_code}`);
      await promptFeedback(connection, old.booking_id);
    }
    await connection.query("UPDATE seats SET status = 'occupied' WHERE seat_id = ?", [rows[0].seat_id]);
    await connection.query('INSERT INTO checkins (checkin_time, checked_in_by, booking_id) VALUES (NOW(), ?, ?)', [actorId, bookingId]);
    await audit(connection, actorId, source === 'qr' ? 'QR_CHECKIN' : 'DESK_CHECKIN', 'bookings', bookingId, `${rows[0].seat_code} (${sessionMinutes} of ${limit.minutes} min, ${limit.reason}${source === 'qr' ? `, confirmed by ${how}` : ''})`);
    await connection.commit();
    committed = true;
    return { seatCode: rows[0].seat_code, sessionMinutes, sessionLimitMinutes: limit.minutes, sessionLimitReason: limit.reason };
  } catch (error) {
    if (!committed) await connection.rollback();
    throw error;
  } finally { connection.release(); }
}

// Ends a session and hands the seat on (reception desk, the student's QR scan, or automatically when away).
async function finishSession(connection, booking, actorId, action) {
  await connection.query("UPDATE bookings SET status = 'completed' WHERE booking_id = ?", [booking.booking_id]);
  await connection.query('UPDATE checkins SET checkout_time = NOW() WHERE booking_id = ? AND checkout_time IS NULL', [booking.booking_id]);
  await syncSeatStatus(connection, booking.seat_id);
  await notifyNextInQueue(connection, booking.seat_id);
  await promptFeedback(connection, booking.booking_id);
  await audit(connection, actorId, action, 'bookings', booking.booking_id, booking.seat_code);
}

async function checkOutBooking({ bookingId, actorId, source = 'desk', studentId = null }) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT b.*, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.booking_id = ? FOR UPDATE', [bookingId]);
    if (!rows.length || rows[0].status !== 'active' || (studentId && Number(rows[0].user_id) !== Number(studentId))) throw statusError('This reservation cannot be checked out.', 400);
    await finishSession(connection, rows[0], actorId, source === 'qr' ? 'QR_CHECKOUT' : 'DESK_CHECKOUT');
    await connection.commit();
    return { seatCode: rows[0].seat_code };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
}

// Everyone at reception (librarians and administrators) gets this notice.
async function notifyStaff(connection, bookingId, type, message) {
  const [staff] = await connection.query("SELECT user_id FROM users WHERE role IN ('Staff', 'Admin') AND is_active = 1");
  for (const member of staff) await notify(connection, member.user_id, bookingId, type, message);
}

// Tells the student queued for a seat that it is now free to check in.
async function notifyNextInQueue(connection, seatId) {
  const [next] = await connection.query(`SELECT b.booking_id, b.user_id, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.seat_id = ? AND b.status = 'upcoming' AND COALESCE(b.hold_from, b.created_at) <= TIMESTAMPADD(MINUTE, ${QUEUE_WINDOW_SQL}, NOW()) ORDER BY COALESCE(b.hold_from, b.created_at) LIMIT 1`, [seatId]);
  if (next.length) await notify(connection, next[0].user_id, next[0].booking_id, 'alert', `Seat ${next[0].seat_code} is free now. Scan the QR code on the seat or go to the library desk to check in.`);
}

async function notify(connection, userId, bookingId, type, message) {
  await connection.query('INSERT INTO notifications (type, message, is_read, created_at, user_id, booking_id) VALUES (?, ?, 0, NOW(), ?, ?)', [type, message, userId, bookingId]);
}

async function audit(connection, userId, action, targetTable, targetId, notes = null) {
  await connection.query('INSERT INTO audit_logs (action, target_table, target_id, performed_at, notes, user_id) VALUES (?, ?, ?, NOW(), ?, ?)', [action, targetTable, targetId, notes, userId]);
}

async function columnExists(table, column) {
  const [rows] = await db.query('SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', [table, column]);
  return rows.length > 0;
}

async function addSeatColumn(name, definition) {
  if (!await columnExists('seats', name)) await db.query(`ALTER TABLE seats ADD COLUMN ${name} ${definition}`);
}

async function addBookingColumn(name, definition) {
  if (!await columnExists('bookings', name)) await db.query(`ALTER TABLE bookings ADD COLUMN ${name} ${definition}`);
}

async function syncFloorPlanSeats() {
  const plan = buildFloorPlanSeats();
  const [existingSeats] = await db.query('SELECT seat_id, seat_code FROM seats ORDER BY seat_id');
  const planCodes = new Set(plan.map((seat) => seat.code));
  const byCode = new Map(existingSeats.filter((seat) => planCodes.has(seat.seat_code)).map((seat) => [seat.seat_code, seat]));
  const legacy = existingSeats.filter((seat) => !planCodes.has(seat.seat_code));
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();
    for (const seat of plan) {
      const metadata = [seat.section, seat.floor, seat.socket ? 1 : 0, seat.type, seat.zone, seat.style, seat.row, seat.side, seat.position];
      const current = byCode.get(seat.code) || legacy.shift();
      if (current) {
        await connection.query('UPDATE seats SET seat_code = ?, section = ?, floor = ?, has_socket = ?, seat_type = ?, layout_zone = ?, layout_style = ?, layout_row = ?, layout_side = ?, layout_position = ?, is_enabled = 1 WHERE seat_id = ?', [seat.code, ...metadata, current.seat_id]);
      } else {
        await connection.query("INSERT INTO seats (seat_code, section, floor, has_socket, status, seat_type, layout_zone, layout_style, layout_row, layout_side, layout_position, is_enabled) VALUES (?, ?, ?, ?, 'available', ?, ?, ?, ?, ?, ?, 1)", [seat.code, ...metadata]);
      }
    }
    if (legacy.length) await connection.query('UPDATE seats SET is_enabled = 0 WHERE seat_id IN (?)', [legacy.map((seat) => seat.seat_id)]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function isAutoIncrement(table, column) {
  const [rows] = await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ? AND extra LIKE '%auto_increment%'", [table, column]);
  return rows.length > 0;
}

// A fresh database (e.g. a new hosted MySQL) gets the core tables in their final shape, so no SQL import is needed.
async function createCoreTables() {
  const [rows] = await db.query("SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'users'");
  if (rows.length) return;
  await db.query("CREATE TABLE users (user_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, student_id VARCHAR(20) NULL, full_name VARCHAR(100) NOT NULL, email VARCHAR(100) NOT NULL, password_hash VARCHAR(255) NOT NULL, role ENUM('Student', 'Staff', 'Admin') DEFAULT 'Student', is_active TINYINT DEFAULT NULL, created_at DATETIME DEFAULT NULL, UNIQUE INDEX uniq_users_student_id (student_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  await db.query("CREATE TABLE seats (seat_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, seat_code VARCHAR(16) NOT NULL, section VARCHAR(30) DEFAULT NULL, floor TINYINT DEFAULT NULL, has_socket TINYINT DEFAULT NULL, status ENUM('available', 'booked', 'pending', 'occupied', 'almostfree', 'out_of_service') NOT NULL DEFAULT 'available', seat_type VARCHAR(20) NOT NULL DEFAULT 'study', layout_zone VARCHAR(80) NULL, layout_style VARCHAR(20) NULL, layout_row SMALLINT NULL, layout_side VARCHAR(12) NULL, layout_position SMALLINT NULL, is_enabled TINYINT(1) NOT NULL DEFAULT 1) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  await db.query("CREATE TABLE bookings (booking_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, session_start DATETIME DEFAULT NULL, session_end DATETIME DEFAULT NULL, status ENUM('upcoming', 'active', 'completed', 'cancelled', 'no-show') DEFAULT 'upcoming', created_at DATETIME DEFAULT NULL, user_id INT DEFAULT NULL, seat_id INT DEFAULT NULL, checkin_warning_sent TINYINT(1) NOT NULL DEFAULT 0, session_warning_sent TINYINT(1) NOT NULL DEFAULT 0, FOREIGN KEY (user_id) REFERENCES users (user_id), FOREIGN KEY (seat_id) REFERENCES seats (seat_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  await db.query('CREATE TABLE checkins (checkin_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, checkin_time DATETIME DEFAULT NULL, checkout_time DATETIME DEFAULT NULL, checked_in_by INT DEFAULT NULL, booking_id INT DEFAULT NULL, FOREIGN KEY (checked_in_by) REFERENCES users (user_id), FOREIGN KEY (booking_id) REFERENCES bookings (booking_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  await db.query("CREATE TABLE notifications (notif_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, type ENUM('confirmation', 'reminder', 'release', 'cancellation', 'alert') NOT NULL, message TEXT DEFAULT NULL, is_read TINYINT DEFAULT NULL, created_at DATETIME DEFAULT NULL, user_id INT DEFAULT NULL, booking_id INT DEFAULT NULL, FOREIGN KEY (user_id) REFERENCES users (user_id), FOREIGN KEY (booking_id) REFERENCES bookings (booking_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  await db.query('CREATE TABLE audit_logs (log_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, action VARCHAR(30) DEFAULT NULL, target_table VARCHAR(30) DEFAULT NULL, target_id INT DEFAULT NULL, performed_at DATETIME DEFAULT NULL, notes TEXT DEFAULT NULL, user_id INT DEFAULT NULL, FOREIGN KEY (user_id) REFERENCES users (user_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  console.log('Created core tables in an empty database.');
}

async function bootstrapDatabase() {
  await createCoreTables();
  if (!await columnExists('users', 'student_id')) await db.query('ALTER TABLE users ADD COLUMN student_id VARCHAR(20) NULL AFTER user_id, ADD UNIQUE INDEX uniq_users_student_id (student_id)');
  await db.query('ALTER TABLE users MODIFY full_name VARCHAR(100) NOT NULL, MODIFY email VARCHAR(100) NOT NULL');
  // Primary keys referenced by foreign keys are only altered when needed; MySQL 8+ can refuse to modify them.
  for (const [table, column] of [['users', 'user_id'], ['seats', 'seat_id'], ['bookings', 'booking_id'], ['checkins', 'checkin_id'], ['notifications', 'notif_id'], ['audit_logs', 'log_id']]) {
    if (!await isAutoIncrement(table, column)) await db.query(`ALTER TABLE ${table} MODIFY ${column} INT NOT NULL AUTO_INCREMENT`);
  }
  await db.query("ALTER TABLE seats MODIFY seat_code VARCHAR(16) NOT NULL, MODIFY status ENUM('available', 'booked', 'pending', 'occupied', 'almostfree', 'out_of_service') NOT NULL DEFAULT 'available'");
  await db.query("ALTER TABLE notifications MODIFY type ENUM('confirmation', 'reminder', 'release', 'cancellation', 'alert') NOT NULL");
  await addSeatColumn('seat_type', "VARCHAR(20) NOT NULL DEFAULT 'study'");
  await addSeatColumn('layout_zone', 'VARCHAR(80) NULL');
  await addSeatColumn('layout_style', 'VARCHAR(20) NULL');
  await addSeatColumn('layout_row', 'SMALLINT NULL');
  await addSeatColumn('layout_side', 'VARCHAR(12) NULL');
  await addSeatColumn('layout_position', 'SMALLINT NULL');
  await addSeatColumn('is_enabled', 'TINYINT(1) NOT NULL DEFAULT 1');
  await addBookingColumn('checkin_warning_sent', 'TINYINT(1) NOT NULL DEFAULT 0');
  await addBookingColumn('session_warning_sent', 'TINYINT(1) NOT NULL DEFAULT 0');
  // When the arrival window starts: the reservation time, or for a "reserve next" booking, when the seat frees.
  await addBookingColumn('hold_from', 'DATETIME NULL');
  await addBookingColumn('extended_minutes', 'SMALLINT NOT NULL DEFAULT 0');
  // The session length chosen for this booking (dynamic: depends on seat demand at check-in).
  await addBookingColumn('session_limit_minutes', 'SMALLINT NULL');
  // How long the student chose to study (15-minute steps, up to the seat's limit).
  await addBookingColumn('requested_minutes', 'SMALLINT NULL');
  await db.query('CREATE TABLE IF NOT EXISTS system_settings (setting_key VARCHAR(80) PRIMARY KEY, setting_value VARCHAR(255) NOT NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)');
  await db.query('CREATE TABLE IF NOT EXISTS user_preferences (user_id INT NOT NULL PRIMARY KEY, pomodoro_enabled TINYINT(1) NOT NULL DEFAULT 0, focus_minutes SMALLINT NOT NULL DEFAULT 25, break_minutes SMALLINT NOT NULL DEFAULT 5, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, CONSTRAINT fk_user_preferences_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE)');
  await db.query('CREATE TABLE IF NOT EXISTS camera_observations (observation_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, camera_name VARCHAR(100) NOT NULL, seat_id INT NOT NULL, is_occupied TINYINT(1) NOT NULL, confidence DECIMAL(5,4) NULL, observed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX idx_camera_observations_seat_time (seat_id, observed_at), CONSTRAINT fk_camera_observations_seat FOREIGN KEY (seat_id) REFERENCES seats(seat_id) ON DELETE CASCADE)');
  // One-time move of the almost-free window from the old 20-minute default to 15, matching "reserve next".
  const [migration] = await db.query("INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES ('migration_reserve_next', 'done')");
  if (migration.affectedRows) await db.query("UPDATE system_settings SET setting_value = '15' WHERE setting_key = 'session_warning_minutes' AND setting_value = '20'");
  await db.query('CREATE TABLE IF NOT EXISTS camera_seat_state (seat_id INT NOT NULL PRIMARY KEY, camera_name VARCHAR(100) NOT NULL, is_occupied TINYINT(1) NOT NULL, confidence DECIMAL(5,4) NULL, state_since DATETIME NOT NULL, last_seen DATETIME NOT NULL, CONSTRAINT fk_camera_seat_state_seat FOREIGN KEY (seat_id) REFERENCES seats(seat_id) ON DELETE CASCADE)');
  await db.query('CREATE TABLE IF NOT EXISTS seat_demand_profile (seat_id INT NOT NULL, day_of_week TINYINT NOT NULL, hour_of_day TINYINT NOT NULL, demand_score DECIMAL(5,4) NOT NULL DEFAULT 0.0000, sentiment_score DECIMAL(5,4) NOT NULL DEFAULT 0.0000, sample_count INT NOT NULL DEFAULT 0, last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY (seat_id, day_of_week, hour_of_day), FOREIGN KEY (seat_id) REFERENCES seats(seat_id))');
  // Typical number of different people using the seat in the fair-share stretch starting at that hour.
  if (!await columnExists('seat_demand_profile', 'expected_people')) await db.query('ALTER TABLE seat_demand_profile ADD COLUMN expected_people DECIMAL(6,2) NOT NULL DEFAULT 0.00 AFTER sentiment_score');
  // Popularity ranking: rebook speed, turned-away demand, combined score, rank within the hour, and the resulting limit.
  for (const [column, definition] of [['rebook_score', 'DECIMAL(5,4) NOT NULL DEFAULT 0'], ['turned_away', 'DECIMAL(7,2) NOT NULL DEFAULT 0'], ['popularity_score', 'DECIMAL(5,4) NOT NULL DEFAULT 0'], ['popularity_rank', 'DECIMAL(5,4) NULL'], ['session_limit_minutes', 'SMALLINT NULL']]) {
    if (!await columnExists('seat_demand_profile', column)) await db.query(`ALTER TABLE seat_demand_profile ADD COLUMN ${column} ${definition}`);
  }
  await db.query("CREATE TABLE IF NOT EXISTS seat_demand_signals (signal_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, seat_id INT NOT NULL, signal_type ENUM('refused', 'finder_pick') NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX idx_signals_seat_time (seat_id, created_at), CONSTRAINT fk_signals_seat FOREIGN KEY (seat_id) REFERENCES seats(seat_id) ON DELETE CASCADE)");
  // One-time move of the release warning from 10 to 5 minutes (15 min to arrive, warning, +5 min).
  const [releaseMigration] = await db.query("INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES ('migration_release_5', 'done')");
  if (releaseMigration.affectedRows) await db.query("UPDATE system_settings SET setting_value = '5' WHERE setting_key = 'release_warning_minutes' AND setting_value = '10'");
  // Away from the seat: when the student was last warned (the away period it was for), "I'm back" scans, and automatic check-outs.
  await addBookingColumn('away_warned_for', 'DATETIME NULL');
  await addBookingColumn('away_reset_at', 'DATETIME NULL');
  await addBookingColumn('auto_checkout_at', 'DATETIME NULL');
  await addBookingColumn('auto_checkout_end', 'DATETIME NULL');
  // Messages: one Reception conversation per student (any librarian answers) and one Administrators conversation per librarian.
  await db.query("CREATE TABLE IF NOT EXISTS message_threads (thread_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, kind ENUM('reception', 'admins') NOT NULL, owner_id INT NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, last_message_at DATETIME NULL, UNIQUE KEY uniq_thread_owner (kind, owner_id), CONSTRAINT fk_thread_owner FOREIGN KEY (owner_id) REFERENCES users(user_id) ON DELETE CASCADE)");
  await db.query('CREATE TABLE IF NOT EXISTS messages (message_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, thread_id INT NOT NULL, sender_id INT NULL, body TEXT NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX idx_messages_thread (thread_id, created_at), CONSTRAINT fk_message_thread FOREIGN KEY (thread_id) REFERENCES message_threads(thread_id) ON DELETE CASCADE, CONSTRAINT fk_message_sender FOREIGN KEY (sender_id) REFERENCES users(user_id) ON DELETE SET NULL)');
  await db.query('CREATE TABLE IF NOT EXISTS message_reads (thread_id INT NOT NULL, user_id INT NOT NULL, last_read_id INT NOT NULL DEFAULT 0, PRIMARY KEY (thread_id, user_id), CONSTRAINT fk_read_thread FOREIGN KEY (thread_id) REFERENCES message_threads(thread_id) ON DELETE CASCADE, CONSTRAINT fk_read_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE)');
  await db.query('CREATE TABLE IF NOT EXISTS seat_feedback (feedback_id INT PRIMARY KEY AUTO_INCREMENT, booking_id INT NOT NULL UNIQUE, seat_id INT NOT NULL, user_id INT NOT NULL, rating TINYINT NOT NULL, tags VARCHAR(255), would_return BOOLEAN NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (booking_id) REFERENCES bookings(booking_id), FOREIGN KEY (seat_id) REFERENCES seats(seat_id))');
  // Cameras used to mark unbooked seats occupied; seat status now comes from bookings only, so undo any leftovers.
  await db.query("UPDATE seats s SET s.status = 'available' WHERE s.status IN ('occupied', 'almostfree', 'booked') AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.seat_id = s.seat_id AND b.status IN ('upcoming', 'active'))");
  // The survey hours used to be an editable setting; they are now fixed (SURVEY_BUSY_HOURS).
  await db.query("DELETE FROM system_settings WHERE setting_key = 'survey_busy_hours'");
  for (const [key, value] of Object.entries(defaults)) await db.query('INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES (?, ?)', [key, value]);
  await syncFloorPlanSeats();
  // Hosted databases must supply their own starting passwords; the demo defaults only apply to a local database.
  const localDatabase = ['localhost', '127.0.0.1'].includes(process.env.DB_HOST || 'localhost');
  const seedPassword = (name, fallback) => process.env[name] || (localDatabase ? fallback : null);
  for (const user of [{ name: 'System Administrator', email: process.env.ADMIN_EMAIL || 'admin@mubas.ac.mw', password: seedPassword('ADMIN_PASSWORD', 'Admin@123'), role: 'Admin', id: 'ADMIN-001' }, { name: 'Library Staff', email: process.env.LIBRARIAN_EMAIL || 'librarian@mubas.ac.mw', password: seedPassword('LIBRARIAN_PASSWORD', 'Library@123'), role: 'Staff', id: 'STAFF-001' }]) {
    const [existing] = await db.query('SELECT user_id FROM users WHERE email = ?', [user.email]);
    if (!existing.length && !user.password) console.warn(`Skipped creating ${user.email}: set a starting password in the environment.`);
    else if (!existing.length) await db.query('INSERT INTO users (student_id, full_name, email, password_hash, role, is_active, created_at) VALUES (?, ?, ?, ?, ?, 1, NOW())', [user.id, user.name, user.email, await bcrypt.hash(user.password, 12), user.role]);
  }
}

async function createImmediateBooking({ studentId, seatId, performedByUserId, source = 'student', holdFrom: requestedSlot = null, durationMinutes = null }) {
  const rules = bookingRules(await settings());
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();
    const advanceSlot = requestedSlot ? await validateAdvanceSlot(connection, requestedSlot, rules) : null;
    const [students] = await connection.query("SELECT user_id, full_name FROM users WHERE user_id = ? AND role = 'Student' AND is_active = 1 FOR UPDATE", [studentId]);
    const [seats] = await connection.query('SELECT * FROM seats WHERE seat_id = ? AND is_enabled = 1 FOR UPDATE', [seatId]);
    const [existing] = await connection.query(`SELECT b.booking_id, b.status, b.seat_id, b.session_end, TIMESTAMPDIFF(SECOND, NOW(), b.session_end) AS seconds_left, EXISTS (SELECT 1 FROM bookings n WHERE n.seat_id = b.seat_id AND n.status = 'upcoming' AND n.user_id <> b.user_id AND COALESCE(n.hold_from, n.created_at) <= TIMESTAMPADD(MINUTE, ${QUEUE_WINDOW_SQL}, b.session_end)) AS seat_taken FROM bookings b WHERE b.user_id = ? AND b.status IN ('upcoming', 'active') FOR UPDATE`, [studentId]);
    const [seatBookings] = await connection.query("SELECT status, session_end, session_end <= TIMESTAMPADD(MINUTE, ?, NOW()) AS in_window FROM bookings WHERE seat_id = ? AND status = 'active' FOR UPDATE", [rules.sessionWarning, seatId]);
    if (!students.length) throw Object.assign(new Error('An active student account is required.'), { status: 404 });
    // A checked-in student whose seat is reserved next may book another seat in the final minutes, to keep studying.
    const current = existing.find((booking) => booking.status === 'active');
    const moving = Boolean(!advanceSlot && existing.length === 1 && current && Number(current.seat_taken) && Number(current.seconds_left) > 0 && Number(current.seconds_left) <= rules.extensionWindow * 60 && Number(current.seat_id) !== Number(seatId));
    if (existing.length && !moving) {
      const reason = existing.length > 1 ? 'You already have your next seat reserved.'
        : current && Number(current.seat_id) === Number(seatId) ? 'This is your current seat.'
        : current && Number(current.seat_taken) && !advanceSlot ? `You can book another seat during the last ${rules.extensionWindow} minutes of your session.`
        : current ? `You already have a checked-in session. You can move to another seat only after someone reserves your seat next, during your last ${rules.extensionWindow} minutes.`
        : 'You already have a booking. Cancel it first to book a different seat or time.';
      throw Object.assign(new Error(reason), { status: 409 });
    }
    if (!seats.length || seats[0].status === 'out_of_service') throw Object.assign(new Error('This seat is not available.'), { status: 409 });
    // A seat in its almost-free window can be reserved next, for when the current session ends.
    const active = seatBookings[0];
    const reserveNext = Boolean(!advanceSlot && active && Number(active.in_window));
    if (!advanceSlot && !reserveNext && seats[0].status !== 'available') throw Object.assign(new Error('This seat is no longer available.'), { status: 409, seatTaken: true });
    const [[{ now }]] = await connection.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS now");
    // The hold starts at the chosen slot, when the seat frees, or (moving seats) when the current session ends.
    const holdFrom = advanceSlot || [now, reserveNext ? active.session_end : now, moving ? current.session_end : now].sort().pop();
    const limit = await sessionLimitFor(connection, seatId, holdFrom, rules);
    // The student's chosen length (default: the seat's limit). It must fit the seat's demand-based limit and closing time.
    // Sessions must fit inside opening hours: no booking while the library is closed, none running past closing time.
    const minutesLeft = minutesUntilClose(rules, holdFrom);
    if (!minutesLeft) throw Object.assign(new Error(`The library is closed now (open ${openingTime(rules, holdFrom)}–${rules.libraryClose} today). Book a time for when it is open.`), { status: 409 });
    if (minutesLeft < MIN_BOOKING_MINUTES) throw Object.assign(new Error(`The library closes at ${rules.libraryClose}, so there is not enough time left to book. Choose a time tomorrow.`), { status: 409 });
    const fitsBeforeClose = minutesLeft - (minutesLeft % DURATION_STEP_MINUTES);
    const requested = durationMinutes === null || durationMinutes === undefined || durationMinutes === '' ? Math.min(limit.minutes, fitsBeforeClose) : Number(durationMinutes);
    if (!Number.isInteger(requested) || requested < MIN_BOOKING_MINUTES || requested % DURATION_STEP_MINUTES) throw Object.assign(new Error(`Choose a study time of at least ${MIN_BOOKING_MINUTES} minutes, in ${DURATION_STEP_MINUTES}-minute steps.`), { status: 400 });
    if (requested > limit.minutes) throw Object.assign(new Error(`${limit.topPercent && limit.reason !== 'quiet' ? `This seat is in the top ${limit.topPercent}% most wanted at that time, so` : 'At that time'} bookings can be up to ${durationText(limit.minutes)}. Choose a shorter time or a less popular seat.`), { status: 409 });
    if (requested > minutesLeft) throw Object.assign(new Error(`The library closes at ${rules.libraryClose}. Choose ${durationText(fitsBeforeClose)} or less.`), { status: 409 });
    const windowMinutes = requested + rules.arrivalWindow;
    // No two bookings on a seat may overlap: active sessions run session_start..session_end, reservations hold_from..session_end.
    const [conflicts] = await connection.query("SELECT DATE_FORMAT(CASE WHEN status = 'active' THEN session_start ELSE COALESCE(hold_from, created_at) END, '%Y-%m-%d %H:%i') AS starts_at, DATE_FORMAT(session_end, '%H:%i') AS ends_at FROM bookings WHERE seat_id = ? AND status IN ('upcoming', 'active') AND (CASE WHEN status = 'active' THEN session_start ELSE COALESCE(hold_from, created_at) END) < TIMESTAMPADD(MINUTE, ?, ?) AND session_end > ? ORDER BY starts_at LIMIT 1 FOR UPDATE", [seatId, windowMinutes, holdFrom, holdFrom]);
    if (conflicts.length) {
      const startsLater = conflicts[0].starts_at > String(holdFrom).slice(0, 16);
      throw Object.assign(new Error(startsLater ? `This seat is already booked from ${conflicts[0].starts_at.slice(11)}. Choose another seat or an earlier time.` : `This seat is booked until ${conflicts[0].ends_at}. Choose another seat or a later time.`), { status: 409, seatTaken: true });
    }
    const [result] = await connection.query("INSERT INTO bookings (session_start, session_end, status, created_at, hold_from, user_id, seat_id, checkin_warning_sent, session_warning_sent, session_limit_minutes, requested_minutes) VALUES (?, TIMESTAMPADD(MINUTE, ?, ?), 'upcoming', NOW(), ?, ?, ?, 0, 0, ?, ?)", [holdFrom, windowMinutes, holdFrom, holdFrom, studentId, seatId, limit.minutes, requested]);
    const [[storedBooking]] = await connection.query('SELECT session_start AS sessionStart, session_end AS sessionEnd, created_at AS createdAt, hold_from AS holdFrom FROM bookings WHERE booking_id = ?', [result.insertId]);
    if (!reserveNext && !advanceSlot) await connection.query("UPDATE seats SET status = 'booked' WHERE seat_id = ?", [seatId]);
    const slotLabel = `${String(holdFrom).slice(0, 10) === String(now).slice(0, 10) ? 'today' : 'tomorrow'} at ${String(holdFrom).slice(11, 16)}`;
    await notify(connection, studentId, result.insertId, 'confirmation', advanceSlot
      ? `Seat ${seats[0].seat_code} is booked for you ${slotLabel}. Check in within ${rules.arrivalWindow} minutes of that time by scanning the seat's QR code or at the reception desk (check-in opens ${rules.arrivalWindow} minutes early). Your session: ${durationText(requested)}.`
      : moving
      ? `Seat ${seats[0].seat_code} is reserved for you from ${String(holdFrom).slice(11, 16)}. When your current session ends, scan the new seat's QR code or go to the reception desk within ${rules.arrivalWindow} minutes to move.`
      : reserveNext
      ? `Seat ${seats[0].seat_code} is reserved for you next. It frees at ${String(holdFrom).slice(11, 16)}; then check in within ${rules.arrivalWindow} minutes by scanning the seat's QR code or at the reception desk.`
      : `Seat ${seats[0].seat_code} is reserved now. Check in within ${rules.arrivalWindow} minutes by scanning the QR code on the seat or at the reception desk. Your ${durationText(requested)} study session starts when you check in.`);
    await audit(connection, performedByUserId || studentId, source === 'desk' ? 'DESK_BOOKING_CREATED' : 'BOOKING_CREATED', 'bookings', result.insertId, `${seats[0].seat_code}, ${requested} min${advanceSlot ? ` (advance for ${String(holdFrom).slice(0, 16)})` : moving ? ' (moving seats)' : reserveNext ? ' (reserved next)' : ''}`);
    await connection.commit();
    return { id: result.insertId, seatId, seatCode: seats[0].seat_code, section: seats[0].section, floor: seats[0].floor, studentName: students[0].full_name, sessionStart: storedBooking.sessionStart, sessionEnd: storedBooking.sessionEnd, createdAt: storedBooking.createdAt, holdFrom: storedBooking.holdFrom, reservedNext: reserveNext, moving, advance: Boolean(advanceSlot), sessionLimitMinutes: limit.minutes, sessionLimitReason: limit.reason, requestedMinutes: requested, extendedMinutes: 0, status: 'upcoming', rules };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function maintainBookings() {
  const rules = bookingRules(await settings());
  const holdMinutes = rules.arrivalWindow + rules.releaseWarning;
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();
    const [warnings] = await connection.query(`SELECT b.booking_id, b.user_id, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.status = 'upcoming' AND b.checkin_warning_sent = 0 AND DATE_ADD(COALESCE(b.hold_from, b.created_at), INTERVAL ${rules.arrivalWindow} MINUTE) <= NOW() AND DATE_ADD(COALESCE(b.hold_from, b.created_at), INTERVAL ${holdMinutes} MINUTE) > NOW() FOR UPDATE`);
    for (const booking of warnings) {
      await connection.query('UPDATE bookings SET checkin_warning_sent = 1 WHERE booking_id = ?', [booking.booking_id]);
      await notify(connection, booking.user_id, booking.booking_id, 'alert', `Please check in within ${rules.releaseWarning} minutes (scan the seat's QR code or go to the library desk). Your reservation for ${booking.seat_code} will otherwise be released.`);
    }
    const [expired] = await connection.query(`SELECT booking_id, user_id, seat_id FROM bookings WHERE status = 'upcoming' AND DATE_ADD(COALESCE(hold_from, created_at), INTERVAL ${holdMinutes} MINUTE) <= NOW() FOR UPDATE`);
    for (const booking of expired) {
      await connection.query("UPDATE bookings SET status = 'no-show' WHERE booking_id = ?", [booking.booking_id]);
      await syncSeatStatus(connection, booking.seat_id);
      await notify(connection, booking.user_id, booking.booking_id, 'release', `Your reservation was released because check-in was not completed within ${holdMinutes} minutes.`);
    }
    // Advance bookings whose time has come now hold their seat.
    const [started] = await connection.query(`SELECT DISTINCT b.seat_id FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.status = 'upcoming' AND COALESCE(b.hold_from, b.created_at) <= TIMESTAMPADD(MINUTE, ${QUEUE_WINDOW_SQL}, NOW()) AND s.status = 'available'`);
    for (const seat of started) await syncSeatStatus(connection, seat.seat_id);
    const [sessionsNearEnd] = await connection.query(`SELECT b.booking_id, b.user_id, b.seat_id, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.status = 'active' AND b.session_warning_sent = 0 AND b.session_end > NOW() AND b.session_end <= TIMESTAMPADD(MINUTE, ?, NOW()) FOR UPDATE`, [rules.sessionWarning]);
    for (const booking of sessionsNearEnd) {
      await connection.query('UPDATE bookings SET session_warning_sent = 1 WHERE booking_id = ?', [booking.booking_id]);
      await connection.query("UPDATE seats SET status = 'almostfree' WHERE seat_id = ? AND status = 'occupied'", [booking.seat_id]);
      await notify(connection, booking.user_id, booking.booking_id, 'alert', `Your session at ${booking.seat_code} ends in about ${rules.sessionWarning} minutes. Other students can now reserve this seat next. If nobody does, you can add more time during the last ${rules.extensionWindow} minutes (how much depends on how popular the seat is).`);
    }
    // Away from the seat (camera sees nobody): warn at half the allowance, end the session when it runs out.
    const [away] = await connection.query(`SELECT b.booking_id, b.user_id, b.seat_id, s.seat_code, u.full_name, b.away_warned_for,
        GREATEST(c.state_since, b.session_start, COALESCE(b.away_reset_at, b.session_start)) AS away_since,
        TIMESTAMPDIFF(SECOND, GREATEST(c.state_since, b.session_start, COALESCE(b.away_reset_at, b.session_start)), NOW()) AS seconds_away,
        ${WANTING_SQL('b.seat_id')} AS wanting
      FROM bookings b JOIN seats s ON s.seat_id = b.seat_id JOIN users u ON u.user_id = b.user_id JOIN camera_seat_state c ON c.seat_id = b.seat_id
      WHERE b.status = 'active' AND b.session_end > NOW() AND c.is_occupied = 0 AND c.last_seen >= NOW() - INTERVAL ${CAMERA_STALE_SECONDS} SECOND`);
    for (const booking of away) {
      const allowance = awayAllowance(booking.wanting, rules);
      const secondsAway = Number(booking.seconds_away);
      if (secondsAway >= allowance * 60) {
        const [ended] = await connection.query("UPDATE bookings SET auto_checkout_at = NOW(), auto_checkout_end = session_end, session_end = NOW() WHERE booking_id = ? AND status = 'active'", [booking.booking_id]);
        if (!ended.affectedRows) continue;
        await finishSession(connection, booking, null, 'AUTO_CHECKOUT_AWAY');
        await notify(connection, booking.user_id, booking.booking_id, 'release', `You were checked out of ${booking.seat_code} because the camera saw nobody at the seat for ${allowance} minutes, so the seat was freed for others. If you are still studying, ask at the reception desk within ${RESTORE_MINUTES} minutes and they can restore your session.`);
        await notifyStaff(connection, booking.booking_id, 'alert', `${booking.seat_code}: ${booking.full_name} was checked out automatically after ${allowance} minutes away from the seat. If this was a mistake, restore the session from the dashboard within ${RESTORE_MINUTES} minutes.`);
      } else if (secondsAway >= allowance * 30 && String(booking.away_warned_for || '') !== String(booking.away_since)) {
        await connection.query('UPDATE bookings SET away_warned_for = ? WHERE booking_id = ?', [booking.away_since, booking.booking_id]);
        const left = Math.max(1, allowance - Math.floor(secondsAway / 60));
        await notify(connection, booking.user_id, booking.booking_id, 'alert', `The camera has not seen you at ${booking.seat_code} for ${Math.floor(secondsAway / 60)} minutes. Come back within ${left} minutes (or scan the QR code on the seat to say you are back), otherwise your session ends and the seat is freed for others.`);
      }
    }
    const [finished] = await connection.query("SELECT booking_id, seat_id FROM bookings WHERE status = 'active' AND session_end <= NOW() FOR UPDATE");
    for (const booking of finished) {
      await connection.query("UPDATE bookings SET status = 'completed' WHERE booking_id = ?", [booking.booking_id]);
      await syncSeatStatus(connection, booking.seat_id);
      await notifyNextInQueue(connection, booking.seat_id);
      await promptFeedback(connection, booking.booking_id);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = { SURVEY_BUSY_HOURS, minutesUntilClose, openingTime, awayAllowance, checkInBooking, checkOutBooking, checkPresence, finishSession, notifyStaff, onLibraryNetwork, statusError, CAMERA_STALE_SECONDS, RESTORE_MINUTES, WANTING_SQL, audit, bookingRules, bootstrapDatabase, createImmediateBooking, defaults, demandProfileReady, maintainBookings, notify, notifyNextInQueue, parseSlot, portalRole, promptFeedback, refreshDemandProfiles, sessionLimitFor, settings, syncSeatStatus, recordDemandSignal, HOURS_SQL, QUEUE_WINDOW_SQL };
