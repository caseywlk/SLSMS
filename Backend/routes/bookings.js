const express = require('express');
const db = require('../config/db');
const { requireRole, verifyToken } = require('../middleware/auth');
const { audit, awayAllowance, minutesUntilClose, bookingRules, checkInBooking, checkOutBooking, checkPresence, createImmediateBooking, notify, notifyNextInQueue, promptFeedback, recordDemandSignal, sessionLimitFor, settings, statusError, syncSeatStatus, CAMERA_STALE_SECONDS, QUEUE_WINDOW_SQL, WANTING_SQL } = require('../services/library');

const router = express.Router();
const format = (row) => ({
  id: row.booking_id,
  seatId: row.seat_id,
  seatCode: row.seat_code,
  section: row.section,
  floor: row.floor,
  sessionStart: row.session_start,
  sessionEnd: row.session_end,
  status: row.status,
  createdAt: row.created_at,
  holdFrom: row.hold_from || row.created_at,
  extendedMinutes: Number(row.extended_minutes || 0),
  sessionLimitMinutes: row.session_limit_minutes === null || row.session_limit_minutes === undefined ? null : Number(row.session_limit_minutes),
  requestedMinutes: row.requested_minutes === null || row.requested_minutes === undefined ? null : Number(row.requested_minutes),
  hasFeedback: Boolean(Number(row.has_feedback || 0)),
  nextBooked: Boolean(Number(row.next_booked || 0)),
  checkinWarningSent: Boolean(row.checkin_warning_sent),
  sessionWarningSent: Boolean(row.session_warning_sent),
  autoCheckoutAt: row.auto_checkout_at || null
});

router.get('/my', verifyToken, requireRole('student'), async (req, res, next) => {
  try {
    const [rows] = await db.query(`SELECT b.*, s.seat_code, s.section, s.floor, EXISTS (SELECT 1 FROM bookings n WHERE n.seat_id = b.seat_id AND n.status = 'upcoming' AND n.booking_id <> b.booking_id AND COALESCE(n.hold_from, n.created_at) <= TIMESTAMPADD(MINUTE, ${QUEUE_WINDOW_SQL}, b.session_end)) AS next_booked, EXISTS (SELECT 1 FROM seat_feedback f WHERE f.booking_id = b.booking_id) AS has_feedback FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.user_id = ? ORDER BY b.session_start DESC`, [req.user.userId]);
    res.json({ bookings: rows.map(format) });
  } catch (error) { next(error); }
});

router.post('/', verifyToken, requireRole('student'), async (req, res, next) => {
  try {
    const seatId = Number(req.body.seatId);
    if (!seatId) return res.status(400).json({ error: 'Select a valid seat first.' });
    // holdFrom: omit (or "now") to book immediately, or a "YYYY-MM-DDTHH:MM" slot today/tomorrow.
    const holdFrom = req.body.holdFrom && req.body.holdFrom !== 'now' ? req.body.holdFrom : null;
    const booking = await createImmediateBooking({ studentId: req.user.userId, seatId, performedByUserId: req.user.userId, holdFrom, durationMinutes: req.body.durationMinutes ?? null });
    res.status(201).json({ booking });
  } catch (error) {
    if (error.seatTaken) await recordDemandSignal(Number(req.body.seatId), 'refused');
    res.status(error.status || 500).json({ error: error.message || 'Could not create booking.' });
  }
});

router.delete('/:id', verifyToken, requireRole('student'), async (req, res, next) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT booking_id, seat_id, status FROM bookings WHERE booking_id = ? AND user_id = ? FOR UPDATE', [req.params.id, req.user.userId]);
    if (!rows.length || rows[0].status !== 'upcoming') throw Object.assign(new Error('Upcoming booking not found.'), { status: 404 });
    await connection.query("UPDATE bookings SET status = 'cancelled' WHERE booking_id = ?", [req.params.id]);
    await syncSeatStatus(connection, rows[0].seat_id);
    await audit(connection, req.user.userId, 'BOOKING_CANCELLED', 'bookings', req.params.id);
    await connection.commit();
    res.json({ message: 'Booking cancelled.' });
  } catch (error) {
    await connection.rollback();
    res.status(error.status || 500).json({ error: error.message || 'Could not cancel booking.' });
  } finally { connection.release(); }
});

router.post('/:id/checkin', verifyToken, requireRole('librarian', 'admin'), async (req, res) => {
  try {
    const result = await checkInBooking({ bookingId: req.params.id, actorId: req.user.userId, source: 'desk' });
    res.json({ message: `Student checked in for ${result.sessionMinutes} minutes.`, ...result });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || 'Could not check in this student.' });
  }
});

router.post('/:id/checkout', verifyToken, requireRole('librarian', 'admin'), async (req, res) => {
  try {
    await checkOutBooking({ bookingId: req.params.id, actorId: req.user.userId, source: 'desk' });
    res.json({ message: 'Student checked out successfully.' });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || 'Could not check out this student.' });
  }
});

// ---------- QR code at the seat ----------
// What the student can do at a scanned seat: check in (their reservation is due), say "I'm back" or check out (their session).
async function scanState(studentId, seatCode) {
  const rules = bookingRules(await settings());
  const [[seat]] = await db.query('SELECT seat_id, seat_code, floor, layout_zone, status FROM seats WHERE seat_code = ? AND is_enabled = 1', [String(seatCode || '').trim().toUpperCase()]);
  if (!seat) throw statusError('This QR code does not match a seat in the library.', 404);
  const [[booking]] = await db.query(`SELECT b.*, s.seat_code, s.section, s.floor, COALESCE(b.hold_from, b.created_at) <= TIMESTAMPADD(MINUTE, ?, NOW()) AS can_check_in,
      c.is_occupied AS camera_occupied, TIMESTAMPDIFF(SECOND, c.last_seen, NOW()) AS camera_age,
      TIMESTAMPDIFF(SECOND, GREATEST(c.state_since, COALESCE(b.session_start, c.state_since), COALESCE(b.away_reset_at, c.state_since)), NOW()) AS seconds_away,
      ${WANTING_SQL('b.seat_id')} AS wanting
    FROM bookings b JOIN seats s ON s.seat_id = b.seat_id LEFT JOIN camera_seat_state c ON c.seat_id = b.seat_id
    WHERE b.user_id = ? AND b.seat_id = ? AND b.status IN ('upcoming', 'active') ORDER BY b.status = 'active' DESC LIMIT 1`, [rules.arrivalWindow, studentId, seat.seat_id]);
  const seatInfo = { id: seat.seat_id, code: seat.seat_code, floor: seat.floor, zone: seat.layout_zone };
  if (!booking) {
    // Scanned the wrong seat: point the student to the seat they actually booked.
    const [[own]] = await db.query("SELECT s.seat_code, s.floor FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.user_id = ? AND b.status IN ('upcoming', 'active') ORDER BY b.status = 'active' DESC LIMIT 1", [studentId]);
    if (own) return { seat: seatInfo, booking: null, actions: [], takenBy: null, message: `This is not your seat. Your booking is for ${own.seat_code} (${Number(own.floor) === 2 ? 'First Floor' : 'Ground Floor'}) — go to that seat and scan its code.` };
    if (seat.status === 'out_of_service') return { seat: seatInfo, booking: null, actions: [], takenBy: null, message: `${seat.seat_code} is out of service at the moment. Please choose another seat.` };
    // Someone else holds this seat: say who (a student or a lecturer/staff member, never their name) and until when.
    const [[other]] = await db.query(`SELECT b.status, u.role, DATE_FORMAT(b.session_end, '%H:%i') AS ends_at, DATE_FORMAT(COALESCE(b.hold_from, b.created_at), '%H:%i') AS starts_at
      FROM bookings b JOIN users u ON u.user_id = b.user_id
      WHERE b.seat_id = ? AND b.user_id <> ? AND (b.status = 'active' OR (b.status = 'upcoming' AND COALESCE(b.hold_from, b.created_at) <= TIMESTAMPADD(MINUTE, ${QUEUE_WINDOW_SQL}, NOW())))
      ORDER BY b.status = 'active' DESC LIMIT 1`, [seat.seat_id, studentId]);
    if (other) {
      const who = other.role === 'Student' ? 'student' : 'lecturer';
      const whoText = who === 'student' ? 'another student' : 'a lecturer';
      return { seat: seatInfo, booking: null, actions: [], takenBy: { who, status: other.status, endsAt: other.ends_at, startsAt: other.starts_at }, message: other.status === 'active' ? `${seat.seat_code} is booked by ${whoText} and in use until ${other.ends_at}. Please choose another seat, or reserve this one next from the floor plan when it is almost free.` : `${seat.seat_code} is booked by ${whoText}, who is on the way (reserved from ${other.starts_at}). Please choose another seat.` };
    }
    return { seat: seatInfo, booking: null, actions: [], takenBy: null, message: `You do not have a booking for ${seat.seat_code}. It is free right now — book it from the floor plan first, then scan again to check in.` };
  }
  if (booking.status === 'upcoming') {
    const ready = Boolean(Number(booking.can_check_in));
    const cameraWorking = booking.camera_age !== null && Number(booking.camera_age) <= CAMERA_STALE_SECONDS;
    if (ready && !cameraWorking) return { seat: seatInfo, booking: format(booking), actions: [], message: `The camera at ${seat.seat_code} is not working right now, so you cannot check in from your phone. Please check in at the reception desk.` };
    return { seat: seatInfo, booking: format(booking), actions: ready ? ['checkin'] : [], message: ready ? `Your reservation for ${seat.seat_code} is ready. Sit down at the seat, then check in — the seat camera confirms you are there.` : `Your booking for ${seat.seat_code} starts at ${String(booking.hold_from || booking.created_at).slice(11, 16)}. Check-in opens ${rules.arrivalWindow} minutes before.` };
  }
  const watched = booking.camera_age !== null && Number(booking.camera_age) <= CAMERA_STALE_SECONDS;
  const away = watched && !Number(booking.camera_occupied) ? { minutes: Math.floor(Number(booking.seconds_away) / 60), allowance: awayAllowance(booking.wanting, rules) } : null;
  return { seat: seatInfo, booking: format(booking), away, actions: ['back', 'checkout'], message: away ? `The camera has not seen you at ${seat.seat_code} for ${away.minutes} min (allowed: ${away.allowance} min). Tap "I'm back" if you are at your seat.` : `You are checked in at ${seat.seat_code}. Scan here again whenever you step away and come back, or check out when you leave.` };
}

router.get('/scan/:seatCode', verifyToken, requireRole('student'), async (req, res) => {
  try { res.json(await scanState(req.user.userId, req.params.seatCode)); } catch (error) { res.status(error.status || 500).json({ error: error.message }); }
});

router.post('/scan/:seatCode', verifyToken, requireRole('student'), async (req, res) => {
  try {
    const state = await scanState(req.user.userId, req.params.seatCode);
    const action = String(req.body.action || '');
    if (!state.booking || !state.actions.includes(action)) throw statusError(state.message, 409);
    if (action === 'checkin') {
      const result = await checkInBooking({ bookingId: state.booking.id, actorId: req.user.userId, source: 'qr', studentId: req.user.userId });
      return res.json({ message: `Checked in at ${result.seatCode} for ${result.sessionMinutes} minutes. Enjoy your study session.`, ...result });
    }
    if (action === 'checkout') {
      await checkOutBooking({ bookingId: state.booking.id, actorId: req.user.userId, source: 'qr', studentId: req.user.userId });
      return res.json({ message: `Checked out of ${state.seat.code}. Thank you — the seat is free for the next student.` });
    }
    // "I'm back": the camera must see the student at the seat (with no working camera there is no away clock to reset).
    await checkPresence(db, state.seat.id, { allowWithoutCamera: true });
    await db.query('UPDATE bookings SET away_reset_at = NOW(), away_warned_for = NULL WHERE booking_id = ? AND status = \'active\'', [state.booking.id]);
    await audit(db, req.user.userId, 'QR_BACK', 'bookings', state.booking.id, state.seat.code);
    res.json({ message: `Welcome back to ${state.seat.code}. Your away timer has been reset.` });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || 'Could not complete this scan.' });
  }
});

// Adds study time in the final minutes of a session, only when nobody has reserved the seat next.
router.post('/:id/extend', verifyToken, requireRole('student', 'librarian', 'admin'), async (req, res) => {
  const rules = bookingRules(await settings());
  const requested = Number(req.body.minutes);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [[target]] = await connection.query('SELECT seat_id FROM bookings WHERE booking_id = ?', [req.params.id]);
    if (target) await connection.query('SELECT seat_id FROM seats WHERE seat_id = ? FOR UPDATE', [target.seat_id]);
    const [rows] = await connection.query('SELECT b.*, s.seat_code, TIMESTAMPDIFF(SECOND, NOW(), b.session_end) AS seconds_left FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.booking_id = ? FOR UPDATE', [req.params.id]);
    const booking = rows[0];
    if (!booking || (req.user.role === 'student' && Number(booking.user_id) !== Number(req.user.userId))) throw Object.assign(new Error('Booking not found.'), { status: 404 });
    if (booking.status !== 'active') throw Object.assign(new Error('Only a checked-in session can be extended.'), { status: 400 });
    const [[clock]] = await connection.query('SELECT NOW() AS now');
    const limitNow = await sessionLimitFor(connection, booking.seat_id, clock.now, rules);
    const allowance = limitNow.minutes - Number(booking.extended_minutes || 0);
    if (allowance <= 0) throw Object.assign(new Error(`No more extra time can be added: this seat allows up to ${limitNow.minutes} extra minutes in total right now${limitNow.reason === 'popular' ? ' because it is in high demand' : ''}.`), { status: 409 });
    if (!Number.isInteger(requested) || requested < 1 || requested > allowance) throw Object.assign(new Error(`Choose up to ${allowance} extra minutes.`), { status: 400 });
    if (Number(booking.seconds_left) <= 0) throw Object.assign(new Error('This session has already ended.'), { status: 409 });
    if (Number(booking.seconds_left) > rules.extensionWindow * 60) throw Object.assign(new Error(`Extra time can be added during the last ${rules.extensionWindow} minutes of the session.`), { status: 409 });
    // Extra time never runs past closing time.
    const untilClose = minutesUntilClose(rules, booking.session_end);
    if (!untilClose) throw Object.assign(new Error(`The library closes at ${rules.libraryClose}, so no more time can be added.`), { status: 409 });
    if (requested > untilClose) throw Object.assign(new Error(`The library closes at ${rules.libraryClose}. You can add up to ${untilClose} minutes.`), { status: 400 });
    const [next] = await connection.query("SELECT DATE_FORMAT(COALESCE(hold_from, created_at), '%H:%i') AS starts_at, GREATEST(0, TIMESTAMPDIFF(MINUTE, ?, COALESCE(hold_from, created_at))) AS minutes_free FROM bookings WHERE seat_id = ? AND status = 'upcoming' AND booking_id <> ? AND COALESCE(hold_from, created_at) < TIMESTAMPADD(MINUTE, ?, ?) ORDER BY COALESCE(hold_from, created_at) LIMIT 1 FOR UPDATE", [booking.session_end, booking.seat_id, booking.booking_id, requested, booking.session_end]);
    if (next.length && Number(next[0].minutes_free) <= 0) throw Object.assign(new Error('Another student has reserved this seat next, so this session cannot be extended.'), { status: 409 });
    if (next.length) throw Object.assign(new Error(`This seat is booked from ${next[0].starts_at}. You can add up to ${next[0].minutes_free} minutes.`), { status: 409 });
    await connection.query('UPDATE bookings SET session_end = TIMESTAMPADD(MINUTE, ?, session_end), extended_minutes = extended_minutes + ?, session_warning_sent = 0 WHERE booking_id = ?', [requested, requested, booking.booking_id]);
    await connection.query("UPDATE seats SET status = 'occupied' WHERE seat_id = ? AND status = 'almostfree'", [booking.seat_id]);
    await notify(connection, booking.user_id, booking.booking_id, 'confirmation', `Your session at ${booking.seat_code} was extended by ${requested} minutes.`);
    await audit(connection, req.user.userId, 'SESSION_EXTENDED', 'bookings', booking.booking_id, `${booking.seat_code} +${requested} min`);
    const [[updated]] = await connection.query('SELECT session_end AS sessionEnd, extended_minutes AS extendedMinutes FROM bookings WHERE booking_id = ?', [booking.booking_id]);
    await connection.commit();
    res.json({ message: `Session extended by ${requested} minutes.`, ...updated });
  } catch (error) {
    await connection.rollback();
    res.status(error.status || 500).json({ error: error.message || 'Could not extend this session.' });
  } finally { connection.release(); }
});

const FEEDBACK_TAGS = ['Good lighting', 'Quiet area', 'Near resources', 'Comfortable', 'Has socket', 'Good view'];

// One rating per completed booking (enforced by the UNIQUE booking_id on seat_feedback).
router.post('/:id/feedback', verifyToken, requireRole('student'), async (req, res) => {
  const rating = Number(req.body.rating);
  const tags = Array.isArray(req.body.tags) ? [...new Set(req.body.tags.map(String))] : [];
  const wouldReturn = req.body.wouldReturn;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: 'Choose a rating from 1 to 5 stars.' });
  if (tags.some((tag) => !FEEDBACK_TAGS.includes(tag))) return res.status(400).json({ error: `Tags must be from: ${FEEDBACK_TAGS.join(', ')}.` });
  if (typeof wouldReturn !== 'boolean') return res.status(400).json({ error: 'Say whether you would return to this seat.' });
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT b.booking_id, b.seat_id, b.user_id, b.status, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.booking_id = ? AND b.user_id = ?', [req.params.id, req.user.userId]);
    if (!rows.length) throw Object.assign(new Error('Booking not found.'), { status: 404 });
    if (rows[0].status !== 'completed') throw Object.assign(new Error('You can rate a seat after your session has finished.'), { status: 400 });
    await connection.query('INSERT INTO seat_feedback (booking_id, seat_id, user_id, rating, tags, would_return) VALUES (?, ?, ?, ?, ?, ?)', [rows[0].booking_id, rows[0].seat_id, req.user.userId, rating, tags.join(',') || null, wouldReturn]);
    await audit(connection, req.user.userId, 'FEEDBACK_SUBMITTED', 'seat_feedback', rows[0].booking_id, `${rows[0].seat_code}: ${rating}/5${wouldReturn ? ', would return' : ''}`);
    await connection.commit();
    res.status(201).json({ message: 'Thanks for rating this seat.' });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'You have already rated this session.' });
    res.status(error.status || 500).json({ error: error.message || 'Could not save your feedback.' });
  } finally { connection.release(); }
});

module.exports = router;
