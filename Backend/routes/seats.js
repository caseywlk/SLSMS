const express = require('express');
const db = require('../config/db');
const { verifyToken } = require('../middleware/auth');
const { SURVEY_BUSY_HOURS, bookingRules, demandProfileReady, parseSlot, recordDemandSignal, settings } = require('../services/library');
const router = express.Router();

// Nobody has a list of which seats have power sockets: computer stations do, and any other seat counts once this many
// students have tagged "Has socket" when rating it.
const SOCKET_CONFIRMATIONS = 2;
const seatFields = `s.seat_id AS id, s.seat_code AS code, s.section, s.floor, (s.has_socket = 1 OR COALESCE(fb.socketVotes, 0) >= ${SOCKET_CONFIRMATIONS}) AS socket, COALESCE(fb.socketVotes, 0) AS socketVotes, s.seat_type AS type, s.layout_zone AS zone, s.layout_style AS layoutStyle, s.layout_row AS layoutRow, s.layout_side AS layoutSide, s.layout_position AS layoutPosition, s.status, COALESCE(b.status, n.status) AS bookingStatus, COALESCE(b.created_at, n.created_at) AS bookingCreatedAt, CASE WHEN b.booking_id IS NULL THEN COALESCE(n.hold_from, n.created_at) END AS bookingHoldFrom, COALESCE(b.session_start, n.session_start) AS sessionStart, COALESCE(b.session_end, n.session_end) AS sessionEnd, (b.booking_id IS NOT NULL AND n.booking_id IS NOT NULL) AS hasNextBooking`;
// The current session, plus a reservation that starts within the almost-free window (reserve next, or an advance booking about to begin).
const seatJoins = "LEFT JOIN bookings b ON b.seat_id = s.seat_id AND b.status = 'active' LEFT JOIN bookings n ON n.seat_id = s.seat_id AND n.status = 'upcoming' AND COALESCE(n.hold_from, n.created_at) <= TIMESTAMPADD(MINUTE, ?, NOW())";
// Demand at the requested time, seat ratings, the next later reservation, and whether a session of the requested length fits.
// maxSessionMinutes comes from the daily popularity ranking (sessionLimitFor); before there is enough history, the longest session.
const insightFields = `p.demand_score AS demandScore, p.sentiment_score AS sentimentScore, p.popularity_score AS popularityScore, p.popularity_rank AS popularityRank,
  CASE WHEN ? THEN COALESCE(p.session_limit_minutes, ?) ELSE ? END AS maxSessionMinutes,
  fb.avgRating, fb.ratingCount, fb.returnRate,
  (SELECT DATE_FORMAT(MIN(COALESCE(f.hold_from, f.created_at)), '%Y-%m-%d %H:%i:%s') FROM bookings f WHERE f.seat_id = s.seat_id AND f.status = 'upcoming' AND COALESCE(f.hold_from, f.created_at) > TIMESTAMPADD(MINUTE, ?, NOW())) AS nextHoldAt,
  (s.status <> 'out_of_service' AND (? IS NOT NULL OR s.status = 'available') AND NOT EXISTS (
    SELECT 1 FROM bookings c WHERE c.seat_id = s.seat_id AND c.status IN ('upcoming', 'active')
      AND (CASE WHEN c.status = 'active' THEN c.session_start ELSE COALESCE(c.hold_from, c.created_at) END) < TIMESTAMPADD(MINUTE, ?, COALESCE(?, NOW()))
      AND c.session_end > COALESCE(?, NOW()))) AS availableForSlot`;
const insightJoins = `LEFT JOIN seat_demand_profile p ON p.seat_id = s.seat_id AND p.day_of_week = DAYOFWEEK(COALESCE(?, NOW())) - 1 AND p.hour_of_day = HOUR(COALESCE(?, NOW()))
  LEFT JOIN (SELECT seat_id, ROUND(AVG(rating), 1) AS avgRating, COUNT(*) AS ratingCount, ROUND(AVG(would_return), 2) AS returnRate, SUM(FIND_IN_SET('Has socket', tags) > 0) AS socketVotes FROM seat_feedback GROUP BY seat_id) fb ON fb.seat_id = s.seat_id`;

// Staff only: who holds each seat, so the dashboard can open the reception desk with that student ready.
const staffFields = ', ub.user_id AS bookingStudentId, ub.full_name AS bookingStudentName, ub.student_id AS bookingStudentReg, ub.email AS bookingStudentEmail';
const staffJoin = 'LEFT JOIN users ub ON ub.user_id = COALESCE(b.user_id, n.user_id)';
const isStaffRequest = (req) => ['librarian', 'admin'].includes(req.user?.role);

const toNumber = (value) => (value === null || value === undefined ? null : Number(value));
const formatSeat = (seat) => ({
  ...seat,
  demandScore: toNumber(seat.demandScore),
  sentimentScore: toNumber(seat.sentimentScore),
  popularityScore: toNumber(seat.popularityScore),
  popularityRank: toNumber(seat.popularityRank),
  // "Top N% most wanted" at that time (1 = the most wanted seat).
  topPercent: seat.popularityRank === null || seat.popularityRank === undefined ? null : Math.max(1, Math.round((1 - Number(seat.popularityRank)) * 100)),
  maxSessionMinutes: toNumber(seat.maxSessionMinutes),
  avgRating: toNumber(seat.avgRating),
  ratingCount: Number(seat.ratingCount || 0),
  socket: Number(seat.socket) ? 1 : 0,
  socketVotes: Number(seat.socketVotes || 0),
  returnRate: toNumber(seat.returnRate),
  availableForSlot: Boolean(Number(seat.availableForSlot)),
});

// Filters: floor, section, socket=true, duration (minutes the student needs), at (YYYY-MM-DDTHH:MM, default now),
// available=true (free for that slot), sort=recommended (free first, then best rated - unrated counts as 3 stars - then least busy).
router.get('/', verifyToken, async (req, res, next) => {
  try {
    const rules = bookingRules(await settings());
    const ready = await demandProfileReady();
    const at = parseSlot(req.query.at)?.sql || null;
    const duration = Math.max(30, Math.min(600, Number.parseInt(req.query.duration, 10) || rules.sessionDuration));
    const filters = ['s.is_enabled = 1'];
    // Placeholder order: insight fields (3 + 1 + 4), then the reservation join (1), then the demand join (2).
    const values = [ready ? 1 : 0, rules.sessionMax, rules.sessionMax, rules.sessionWarning, at, duration + rules.arrivalWindow, at, at, rules.sessionWarning, at, at];
    if (req.query.floor) { filters.push('s.floor = ?'); values.push(Number(req.query.floor)); }
    if (req.query.section) { filters.push('s.section = ?'); values.push(req.query.section); }
    if (req.query.socket === 'true') filters.push(`(s.has_socket = 1 OR COALESCE(fb.socketVotes, 0) >= ${SOCKET_CONFIRMATIONS})`);
    const havings = [];
    if (req.query.available === 'true') havings.push('availableForSlot = 1');
    // Only seats whose fair share at that time allows a session of the requested length.
    if (req.query.duration) { havings.push('maxSessionMinutes >= ?'); values.push(duration); }
    const having = havings.length ? `HAVING ${havings.join(' AND ')}` : '';
    const order = req.query.sort === 'recommended'
      ? 'availableForSlot DESC, COALESCE(fb.avgRating, 3) DESC, COALESCE(p.popularity_score, 0) ASC, s.floor, s.seat_code'
      : 's.floor, s.seat_code';
    const limit = req.query.limit ? 'LIMIT ?' : '';
    if (req.query.limit) values.push(Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 10)));
    const staff = isStaffRequest(req);
    const [seats] = await db.query(`SELECT ${seatFields}, ${insightFields}${staff ? staffFields : ''} FROM seats s ${seatJoins} ${insightJoins} ${staff ? staffJoin : ''} WHERE ${filters.join(' AND ')} ${having} ORDER BY ${order} ${limit}`, values);
    const [[clock]] = await db.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS now");
    res.json({ seats: seats.map(formatSeat), bookingRules: rules, demandReady: ready, serverNow: clock.now });
  } catch (error) { next(error); }
});

// Typical demand by hour for a weekday (0 = Sunday, default today), to show when the library is busy.
// With ?hour=H it also returns each seat's demand and sentiment for that hour.
// Survey answers as hourly busy-times rows, limited to opening hours.
function surveyHours(rules, day) {
  const survey = SURVEY_BUSY_HOURS;
  const open = Number((day === 0 ? rules.libraryOpenSunday : rules.libraryOpen).slice(0, 2));
  const closeHour = Number(rules.libraryClose.slice(0, 2));
  const close = closeHour <= open ? 24 : closeHour;
  const hours = [];
  for (let hour = open; hour < close; hour += 1) {
    const share = Math.min(100, Math.max(0, Number(survey[hour]) || 0)) / 100;
    hours.push({ hour, demand: share, busySeats: 0, quietSeats: 0, seats: 1 });
  }
  return hours;
}

router.get('/demand', verifyToken, async (req, res, next) => {
  try {
    const rules = bookingRules(await settings());
    const [[today]] = await db.query('SELECT DAYOFWEEK(NOW()) - 1 AS day, HOUR(NOW()) AS hour');
    const day = Number.isInteger(Number(req.query.day)) && req.query.day !== undefined && Number(req.query.day) >= 0 && Number(req.query.day) <= 6 ? Number(req.query.day) : Number(today.day);
    const [hours] = await db.query('SELECT hour_of_day AS hour, ROUND(AVG(demand_score), 4) AS demand, SUM(demand_score >= ?) AS busySeats, SUM(demand_score < ?) AS quietSeats, COUNT(*) AS seats FROM seat_demand_profile WHERE day_of_week = ? GROUP BY hour_of_day ORDER BY hour_of_day', [rules.highDemandThreshold, rules.lowDemandThreshold, day]);
    const [[updated]] = await db.query("SELECT DATE_FORMAT(MAX(last_updated), '%Y-%m-%d %H:%i') AS lastUpdated FROM seat_demand_profile");
    const response = {
      day,
      today: Number(today.day),
      currentHour: Number(today.hour),
      ready: await demandProfileReady(),
      thresholds: { high: rules.highDemandThreshold, low: rules.lowDemandThreshold },
      lastUpdated: updated.lastUpdated,
      hours: hours.map((row) => ({ hour: Number(row.hour), demand: Number(row.demand), busySeats: Number(row.busySeats), quietSeats: Number(row.quietSeats), seats: Number(row.seats) })),
      source: 'bookings',
    };
    // Sundays: only the hours the library is open.
    if (day === 0) response.hours = response.hours.filter((row) => row.hour >= Number(rules.libraryOpenSunday.slice(0, 2)));
    // Until there is a week of real bookings, busy times come from the student survey (when students like to study).
    if (!response.ready) {
      response.source = 'survey';
      response.hours = surveyHours(rules, day);
    }
    if (req.query.hour !== undefined) {
      const [seats] = await db.query('SELECT seat_id AS seatId, demand_score AS demandScore, sentiment_score AS sentimentScore, sample_count AS sampleCount FROM seat_demand_profile WHERE day_of_week = ? AND hour_of_day = ?', [day, Number.parseInt(req.query.hour, 10) || 0]);
      response.seats = seats.map((seat) => ({ seatId: seat.seatId, demandScore: Number(seat.demandScore), sentimentScore: Number(seat.sentimentScore), sampleCount: Number(seat.sampleCount) }));
    }
    res.json(response);
  } catch (error) { next(error); }
});

// A student picked this seat in "Find me a seat": counts as demand for the popularity ranking.
router.post('/:id/interest', verifyToken, async (req, res) => {
  await recordDemandSignal(Number(req.params.id), 'finder_pick');
  res.status(202).json({ ok: true });
});

router.get('/:id', verifyToken, async (req, res, next) => {
  try {
    const rules = bookingRules(await settings());
    const ready = await demandProfileReady();
    const [rows] = await db.query(`SELECT ${seatFields}, ${insightFields} FROM seats s ${seatJoins} ${insightJoins} WHERE s.seat_id = ? AND s.is_enabled = 1`, [ready ? 1 : 0, rules.sessionMax, rules.sessionMax, rules.sessionWarning, null, rules.sessionDuration + rules.arrivalWindow, null, null, rules.sessionWarning, null, null, req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Seat not found.' });
    res.json({ seat: formatSeat(rows[0]) });
  } catch (error) { next(error); }
});

module.exports = router;
