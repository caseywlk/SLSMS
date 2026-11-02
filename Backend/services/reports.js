// Reports for library staff: usage figures for the charts, plus written suggestions ("insights").
// Insights come from simple, explainable rules applied to the numbers below; each one says what data it is based on.
// Nothing here changes settings or bookings — people decide what to do.
const db = require('../config/db');
const { bookingRules, settings } = require('./library');

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hourLabel = (hour) => `${String(hour).padStart(2, '0')}:00`;
const percent = (value) => `${Math.round(value * 100)}%`;
const round = (value, places = 1) => (value === null || value === undefined ? null : Number(Number(value).toFixed(places)));

async function buildReport(requestedDays = 30) {
  const days = [7, 30, 90, 365].includes(requestedDays) ? requestedDays : 30;
  const rules = bookingRules(await settings());
  const since = [days];

  const [[summary]] = await db.query(`SELECT COUNT(*) AS total, SUM(status = 'completed') AS completed, SUM(status = 'no-show') AS noShows, SUM(status = 'cancelled') AS cancelled,
      SUM(status IN ('upcoming', 'active')) AS current, SUM(extended_minutes > 0) AS extended, AVG(NULLIF(extended_minutes, 0)) AS avgExtension,
      SUM(auto_checkout_at IS NOT NULL) AS awayCheckouts, COUNT(DISTINCT user_id) AS students
    FROM bookings WHERE created_at >= NOW() - INTERVAL ? DAY`, since);
  const [[sessions]] = await db.query(`SELECT AVG(TIMESTAMPDIFF(MINUTE, c.checkin_time, LEAST(b.session_end, COALESCE(c.checkout_time, b.session_end)))) AS avgMinutes, COUNT(*) AS n
    FROM checkins c JOIN bookings b ON b.booking_id = c.booking_id WHERE b.status = 'completed' AND c.checkin_time >= NOW() - INTERVAL ? DAY`, since);
  const [actions] = await db.query(`SELECT action, COUNT(*) AS n FROM audit_logs WHERE performed_at >= NOW() - INTERVAL ? DAY AND action IN ('SEAT_MOVED', 'QR_CHECKIN', 'DESK_CHECKIN', 'QR_CHECKOUT', 'DESK_CHECKOUT', 'SESSION_RESTORED', 'BOOKING_EXTENDED') GROUP BY action`, since);
  const actionCount = (name) => Number(actions.find((row) => row.action === name)?.n || 0);
  const [[signals]] = await db.query("SELECT SUM(signal_type = 'refused') AS refused FROM seat_demand_signals WHERE created_at >= NOW() - INTERVAL ? DAY", since);
  const [[cameras]] = await db.query('SELECT COUNT(*) AS covered, COUNT(DISTINCT camera_name) AS cameras FROM camera_seat_state');

  // When students arrive (check-in time, or the booking time for reservations not yet claimed).
  const [heat] = await db.query(`SELECT DAYOFWEEK(COALESCE(session_start, hold_from, created_at)) - 1 AS day, HOUR(COALESCE(session_start, hold_from, created_at)) AS hour, COUNT(*) AS n
    FROM bookings WHERE status IN ('active', 'completed') AND created_at >= NOW() - INTERVAL ? DAY GROUP BY day, hour`, since);
  const [daily] = await db.query(`SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS day, COUNT(*) AS total, SUM(status = 'no-show') AS noShows
    FROM bookings WHERE created_at >= NOW() - INTERVAL ? DAY GROUP BY day ORDER BY day`, since);
  const [seatRows] = await db.query(`SELECT s.seat_id AS id, s.seat_code AS code, s.floor, COALESCE(s.layout_zone, s.section) AS zone, s.seat_type AS type,
      (SELECT COUNT(*) FROM bookings b WHERE b.seat_id = s.seat_id AND b.status IN ('active', 'completed') AND b.created_at >= NOW() - INTERVAL ? DAY) AS uses,
      (SELECT COUNT(*) FROM seat_feedback f WHERE f.seat_id = s.seat_id AND f.created_at >= NOW() - INTERVAL ? DAY) AS ratings,
      (SELECT AVG(f.rating) FROM seat_feedback f WHERE f.seat_id = s.seat_id AND f.created_at >= NOW() - INTERVAL ? DAY) AS avgRating,
      (SELECT AVG(f.would_return) FROM seat_feedback f WHERE f.seat_id = s.seat_id AND f.created_at >= NOW() - INTERVAL ? DAY) AS returnRate
    FROM seats s WHERE s.is_enabled = 1 ORDER BY s.floor, s.seat_code`, [days, days, days, days]);
  const [tagRows] = await db.query('SELECT tags FROM seat_feedback WHERE created_at >= NOW() - INTERVAL ? DAY AND tags IS NOT NULL AND tags <> \'\'', since);

  const seats = seatRows.map((row) => ({ ...row, uses: Number(row.uses), ratings: Number(row.ratings), avgRating: round(row.avgRating), returnRate: round(row.returnRate, 2) }));
  const rated = seats.filter((seat) => seat.ratings > 0);
  const byRating = (direction) => [...rated].sort((a, b) => direction * (a.avgRating - b.avgRating) || b.ratings - a.ratings).slice(0, 5);
  const tagCounts = {};
  for (const row of tagRows) for (const tag of String(row.tags).split(',').map((item) => item.trim()).filter(Boolean)) tagCounts[tag] = (tagCounts[tag] || 0) + 1;
  const tags = Object.entries(tagCounts).map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count);

  const zoneMap = {};
  for (const seat of seats) {
    const key = `${seat.floor}|${seat.zone || 'Other'}`;
    const zone = zoneMap[key] || (zoneMap[key] = { zone: seat.zone || 'Other', floor: seat.floor, seats: 0, uses: 0, ratings: 0, ratingTotal: 0 });
    zone.seats += 1;
    zone.uses += seat.uses;
    zone.ratings += seat.ratings;
    zone.ratingTotal += (seat.avgRating || 0) * seat.ratings;
  }
  const zones = Object.values(zoneMap).map((zone) => ({ zone: zone.zone, floor: zone.floor, seats: zone.seats, uses: zone.uses, usesPerSeat: round(zone.uses / zone.seats, 2), avgRating: zone.ratings ? round(zone.ratingTotal / zone.ratings) : null })).sort((a, b) => b.usesPerSeat - a.usesPerSeat);
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, total: heat.filter((cell) => Number(cell.hour) === hour).reduce((sum, cell) => sum + Number(cell.n), 0) })).filter((row) => row.total > 0);

  const totals = {
    days,
    totalBookings: Number(summary.total || 0),
    completedBookings: Number(summary.completed || 0),
    noShows: Number(summary.noShows || 0),
    cancelled: Number(summary.cancelled || 0),
    current: Number(summary.current || 0),
    students: Number(summary.students || 0),
    avgSessionMinutes: sessions.avgMinutes === null ? null : Math.round(Number(sessions.avgMinutes)),
    extendedSessions: Number(summary.extended || 0),
    avgExtensionMinutes: summary.avgExtension === null ? null : Math.round(Number(summary.avgExtension)),
    seatMoves: actionCount('SEAT_MOVED'),
    qrCheckins: actionCount('QR_CHECKIN'),
    deskCheckins: actionCount('DESK_CHECKIN'),
    awayCheckouts: Number(summary.awayCheckouts || 0),
    restored: actionCount('SESSION_RESTORED'),
    turnedAway: Number(signals.refused || 0),
    camerasCovering: Number(cameras.covered || 0),
    cameras: Number(cameras.cameras || 0),
  };
  const claimed = totals.completedBookings + totals.noShows;
  totals.noShowRate = claimed ? round(totals.noShows / claimed, 3) : null;

  const report = {
    summary: { ...totals, totalBookings: totals.totalBookings, completedBookings: totals.completedBookings, noShows: totals.noShows },
    hours,
    heatmap: heat.map((cell) => ({ day: Number(cell.day), hour: Number(cell.hour), count: Number(cell.n) })),
    daily: daily.map((row) => ({ day: row.day, total: Number(row.total), noShows: Number(row.noShows) })),
    lovedSeats: byRating(-1),
    leastLovedSeats: byRating(1).filter((seat) => !byRating(-1).slice(0, 2).some((top) => top.id === seat.id)),
    mostUsedSeats: [...seats].sort((a, b) => b.uses - a.uses).slice(0, 5).filter((seat) => seat.uses > 0),
    unusedSeats: seats.filter((seat) => seat.uses === 0).map((seat) => seat.code),
    tags,
    zones,
  };
  report.insights = buildInsights(report, rules);
  return report;
}

// Each rule looks at one pattern and, when it applies, writes a suggestion with the numbers behind it.
function buildInsights(report, rules) {
  const { summary, heatmap, zones, tags } = report;
  const period = `the last ${summary.days} days`;
  const insights = [];
  const add = (tone, title, text, basis) => insights.push({ tone, title, text, basis });

  if (summary.totalBookings < 20) add('info', 'Still learning the library’s patterns', `Only ${summary.totalBookings} bookings were made in ${period}. The suggestions below become more reliable as more students use the system.`, `${summary.totalBookings} bookings`);

  const peak = [...heatmap].sort((a, b) => b.count - a.count)[0];
  if (peak && peak.count >= 3) add('action', `Busiest time: ${DAYS[peak.day]}s around ${hourLabel(peak.hour)}`, `More students start sessions then than at any other time. Consider an extra librarian at reception, and remind students they can book ahead or use the seat finder.`, `${peak.count} check-ins in that hour over ${period}`);

  const dayTotals = DAYS.map((name, day) => ({ name, total: heatmap.filter((cell) => cell.day === day).reduce((sum, cell) => sum + cell.count, 0) }));
  const usedDays = dayTotals.filter((day) => day.total > 0);
  if (usedDays.length >= 3) {
    const quiet = [...usedDays].sort((a, b) => a.total - b.total)[0];
    add('info', `Quietest day: ${quiet.name}`, `A good day for cleaning, maintenance, or moving furniture with the least disruption.`, `${quiet.total} check-ins on ${quiet.name}s in ${period}`);
  }

  if (summary.noShowRate !== null && summary.completedBookings + summary.noShows >= 10) {
    if (summary.noShowRate >= 0.2) add('action', `${percent(summary.noShowRate)} of reservations are never claimed`, `Seats sit empty while held for students who do not come. You could shorten the arrival window (now ${rules.arrivalWindow} min) so unclaimed seats free up sooner, or remind students to cancel when plans change.`, `${summary.noShows} no-shows out of ${summary.completedBookings + summary.noShows} reservations`);
    else if (summary.noShowRate <= 0.08) add('good', 'Students claim almost every reservation', `Only ${percent(summary.noShowRate)} of reservations were released as no-shows. The ${rules.arrivalWindow}-minute arrival window is working well.`, `${summary.noShows} no-shows out of ${summary.completedBookings + summary.noShows}`);
  }

  const weakSeat = report.leastLovedSeats.find((seat) => seat.ratings >= 3 && seat.avgRating < 3);
  if (weakSeat) add('action', `Check seat ${weakSeat.code}`, `Students rate it ${weakSeat.avgRating} out of 5${weakSeat.returnRate !== null ? `, and only ${percent(weakSeat.returnRate)} would sit there again` : ''}. It may have a fault (light, socket, chair) or a noise problem nearby.`, `${weakSeat.ratings} ratings in ${period}`);
  const bestSeat = report.lovedSeats.find((seat) => seat.ratings >= 3 && seat.avgRating >= 4);
  if (bestSeat) add('good', `Students love seat ${bestSeat.code}`, `Rated ${bestSeat.avgRating} out of 5. Whatever makes it good (light, quiet, position) may be worth copying in other areas.`, `${bestSeat.ratings} ratings in ${period}`);

  if (tags.length) {
    const totalTags = tags.reduce((sum, tag) => sum + tag.count, 0);
    add('info', `What students value most: ${tags[0].tag.toLowerCase()}`, `${percent(tags[0].count / totalTags)} of all feedback tags mention it${tags[1] ? `, followed by ${tags[1].tag.toLowerCase()}` : ''}. Keep this in mind when arranging or adding seats.`, `${totalTags} tags from student ratings`);
  }

  if (summary.totalBookings >= 20 && report.unusedSeats.length) add('action', `${report.unusedSeats.length} ${report.unusedSeats.length === 1 ? 'seat was' : 'seats were'} never used`, `For example ${report.unusedSeats.slice(0, 4).join(', ')}. They may be hard to find, uncomfortable, or in a poor spot — consider checking them or moving them to a busier area.`, `No completed sessions in ${period}`);

  const usedZones = zones.filter((zone) => zone.seats >= 2);
  if (usedZones.length >= 2 && usedZones[0].usesPerSeat > 0) {
    const busiest = usedZones[0];
    const quietest = usedZones[usedZones.length - 1];
    const ratio = quietest.usesPerSeat ? busiest.usesPerSeat / quietest.usesPerSeat : null;
    if (ratio === null || ratio >= 2) add('action', `${busiest.zone} is in much higher demand`, `Each seat there is used ${ratio ? `${round(ratio)}× as often` : 'far more often'} as in ${quietest.zone}. If possible, add seats of that kind or move some from the quieter area.`, `${busiest.usesPerSeat} vs ${quietest.usesPerSeat} sessions per seat in ${period}`);
  }

  if (summary.turnedAway >= 10) add('action', `Students were turned away ${summary.turnedAway} times`, `These are attempts to book seats that were already taken. At busy times demand is higher than the seats available; the popularity ranking already shortens sessions on the most wanted seats.`, `Refused booking attempts in ${period}`);

  if (summary.completedBookings >= 10 && summary.awayCheckouts / summary.completedBookings >= 0.1) add('action', `${summary.awayCheckouts} sessions ended because students left their seats`, `Students may be leaving without checking out. A reminder at reception, or a sign at each seat about scanning the QR code to check out, could help.`, `${percent(summary.awayCheckouts / summary.completedBookings)} of completed sessions`);

  if (summary.completedBookings >= 10 && summary.extendedSessions / summary.completedBookings >= 0.3) add('info', 'Students often need more time', `${percent(summary.extendedSessions / summary.completedBookings)} of sessions were extended (on average by ${summary.avgExtensionMinutes} min). If quiet seats keep needing extensions, consider raising the longest session (now ${rules.sessionMax} min).`, `${summary.extendedSessions} extended sessions`);

  const checkins = summary.qrCheckins + summary.deskCheckins;
  if (checkins >= 10) add(summary.qrCheckins / checkins >= 0.5 ? 'good' : 'info', `${percent(summary.qrCheckins / checkins)} of check-ins were made by QR code`, summary.qrCheckins / checkins >= 0.5 ? 'Most students check themselves in at the seat, which keeps the reception queue short.' : 'More students could check in by scanning the seat QR code, which saves time at the reception desk.', `${summary.qrCheckins} QR and ${summary.deskCheckins} desk check-ins`);

  return insights;
}

module.exports = { buildReport, buildInsights };
