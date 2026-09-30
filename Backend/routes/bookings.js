const express = require('express');
const db = require('../config/db');
const { requireRole, verifyToken } = require('../middleware/auth');
const { audit, bookingRules, createImmediateBooking, notify, notifyNextInQueue, settings, syncSeatStatus } = require('../services/library');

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
  nextBooked: Boolean(Number(row.next_booked || 0)),
  checkinWarningSent: Boolean(row.checkin_warning_sent),
  sessionWarningSent: Boolean(row.session_warning_sent)
});

router.get('/my', verifyToken, requireRole('student'), async (req, res, next) => {
  try {
    const [rows] = await db.query("SELECT b.*, s.seat_code, s.section, s.floor, EXISTS (SELECT 1 FROM bookings n WHERE n.seat_id = b.seat_id AND n.status = 'upcoming' AND n.booking_id <> b.booking_id) AS next_booked FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.user_id = ? ORDER BY b.session_start DESC", [req.user.userId]);
    res.json({ bookings: rows.map(format) });
  } catch (error) { next(error); }
});

router.post('/', verifyToken, requireRole('student'), async (req, res, next) => {
  try {
    const seatId = Number(req.body.seatId);
    if (!seatId) return res.status(400).json({ error: 'Select a valid seat first.' });
    const booking = await createImmediateBooking({ studentId: req.user.userId, seatId, performedByUserId: req.user.userId });
    res.status(201).json({ booking });
  } catch (error) {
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

router.post('/:id/checkin', verifyToken, requireRole('librarian', 'admin'), async (req, res, next) => {
  const rules = bookingRules(await settings());
  const arrivalLimit = rules.arrivalWindow + rules.releaseWarning;
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT b.*, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.booking_id = ? FOR UPDATE', [req.params.id]);
    if (!rows.length || rows[0].status !== 'upcoming') throw Object.assign(new Error('This reservation cannot be checked in.'), { status: 400 });
    const [inUse] = await connection.query("SELECT session_end FROM bookings WHERE seat_id = ? AND status = 'active' AND booking_id <> ? FOR UPDATE", [rows[0].seat_id, req.params.id]);
    if (inUse.length) throw Object.assign(new Error(`${rows[0].seat_code} is still in use until ${String(inUse[0].session_end).slice(11, 16)}. Check out the current student first.`), { status: 409 });
    const [checkedIn] = await connection.query(`UPDATE bookings SET status = 'active', session_start = NOW(), session_end = CASE WHEN NOW() <= DATE_ADD(COALESCE(hold_from, created_at), INTERVAL ${rules.arrivalWindow} MINUTE) THEN TIMESTAMPADD(MINUTE, ?, NOW()) ELSE TIMESTAMPADD(MINUTE, ?, COALESCE(hold_from, created_at)) END WHERE booking_id = ? AND status = 'upcoming' AND DATE_ADD(COALESCE(hold_from, created_at), INTERVAL ${arrivalLimit} MINUTE) > NOW()`, [rules.sessionDuration, rules.sessionDuration + rules.arrivalWindow, req.params.id]);
    if (!checkedIn.affectedRows) {
      await connection.query("UPDATE bookings SET status = 'no-show' WHERE booking_id = ?", [req.params.id]);
      await syncSeatStatus(connection, rows[0].seat_id);
      await notify(connection, rows[0].user_id, req.params.id, 'release', `Your reservation for ${rows[0].seat_code} was released because the desk check-in window expired.`);
      await connection.commit();
      return res.status(409).json({ error: 'The desk check-in window has expired; this seat has been released.' });
    }
    // Checking in at a new seat ends the student's previous session and hands that seat to whoever is next.
    const [previous] = await connection.query("SELECT b.booking_id, b.seat_id, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.user_id = ? AND b.status = 'active' AND b.booking_id <> ? FOR UPDATE", [rows[0].user_id, req.params.id]);
    for (const old of previous) {
      await connection.query("UPDATE bookings SET status = 'completed' WHERE booking_id = ?", [old.booking_id]);
      await connection.query('UPDATE checkins SET checkout_time = NOW() WHERE booking_id = ? AND checkout_time IS NULL', [old.booking_id]);
      await syncSeatStatus(connection, old.seat_id);
      await notifyNextInQueue(connection, old.seat_id);
      await audit(connection, req.user.userId, 'SEAT_MOVED', 'bookings', old.booking_id, `${old.seat_code} -> ${rows[0].seat_code}`);
    }
    await connection.query("UPDATE seats SET status = 'occupied' WHERE seat_id = ?", [rows[0].seat_id]);
    await connection.query('INSERT INTO checkins (checkin_time, checked_in_by, booking_id) VALUES (NOW(), ?, ?)', [req.user.userId, req.params.id]);
    await audit(connection, req.user.userId, 'DESK_CHECKIN', 'bookings', req.params.id, rows[0].seat_code);
    await connection.commit();
    res.json({ message: 'Student checked in successfully.' });
  } catch (error) {
    await connection.rollback();
    res.status(error.status || 500).json({ error: error.message || 'Could not check in this student.' });
  } finally { connection.release(); }
});

router.post('/:id/checkout', verifyToken, requireRole('librarian', 'admin'), async (req, res, next) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT b.*, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.booking_id = ? FOR UPDATE', [req.params.id]);
    if (!rows.length || rows[0].status !== 'active') throw Object.assign(new Error('This reservation cannot be checked out.'), { status: 400 });
    await connection.query("UPDATE bookings SET status = 'completed' WHERE booking_id = ?", [req.params.id]);
    await syncSeatStatus(connection, rows[0].seat_id);
    await notifyNextInQueue(connection, rows[0].seat_id);
    await connection.query('UPDATE checkins SET checkout_time = NOW() WHERE booking_id = ? AND checkout_time IS NULL', [req.params.id]);
    await audit(connection, req.user.userId, 'DESK_CHECKOUT', 'bookings', req.params.id, rows[0].seat_code);
    await connection.commit();
    res.json({ message: 'Student checked out successfully.' });
  } catch (error) {
    await connection.rollback();
    res.status(error.status || 500).json({ error: error.message || 'Could not check out this student.' });
  } finally { connection.release(); }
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
    const allowance = rules.maxExtension - Number(booking.extended_minutes || 0);
    if (allowance <= 0) throw Object.assign(new Error(`This session already has the maximum ${rules.maxExtension} extra minutes.`), { status: 409 });
    if (!Number.isInteger(requested) || requested < 1 || requested > allowance) throw Object.assign(new Error(`Choose up to ${allowance} extra minutes.`), { status: 400 });
    if (Number(booking.seconds_left) <= 0) throw Object.assign(new Error('This session has already ended.'), { status: 409 });
    if (Number(booking.seconds_left) > rules.extensionWindow * 60) throw Object.assign(new Error(`Extra time can be added during the last ${rules.extensionWindow} minutes of the session.`), { status: 409 });
    const [next] = await connection.query("SELECT booking_id FROM bookings WHERE seat_id = ? AND status = 'upcoming' AND booking_id <> ? FOR UPDATE", [booking.seat_id, booking.booking_id]);
    if (next.length) throw Object.assign(new Error('Another student has reserved this seat next, so this session cannot be extended.'), { status: 409 });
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

module.exports = router;
