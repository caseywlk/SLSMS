const express = require('express');
const db = require('../config/db');
const { requireRole, verifyToken } = require('../middleware/auth');
const { audit, bookingRules, createImmediateBooking, notify, settings } = require('../services/library');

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
  checkinWarningSent: Boolean(row.checkin_warning_sent),
  sessionWarningSent: Boolean(row.session_warning_sent)
});

router.get('/my', verifyToken, requireRole('student'), async (req, res, next) => {
  try {
    const [rows] = await db.query('SELECT b.*, s.seat_code, s.section, s.floor FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.user_id = ? ORDER BY b.session_start DESC', [req.user.userId]);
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
    await connection.query("UPDATE seats SET status = 'available' WHERE seat_id = ?", [rows[0].seat_id]);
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
    const [checkedIn] = await connection.query(`UPDATE bookings SET status = 'active', session_start = NOW(), session_end = CASE WHEN NOW() <= DATE_ADD(created_at, INTERVAL ${rules.arrivalWindow} MINUTE) THEN TIMESTAMPADD(MINUTE, ?, NOW()) ELSE TIMESTAMPADD(MINUTE, ?, created_at) END WHERE booking_id = ? AND status = 'upcoming' AND DATE_ADD(created_at, INTERVAL ${arrivalLimit} MINUTE) > NOW()`, [rules.sessionDuration, rules.sessionDuration + rules.arrivalWindow, req.params.id]);
    if (!checkedIn.affectedRows) {
      await connection.query("UPDATE bookings SET status = 'no-show' WHERE booking_id = ?", [req.params.id]);
      await connection.query("UPDATE seats SET status = 'available' WHERE seat_id = ?", [rows[0].seat_id]);
      await notify(connection, rows[0].user_id, req.params.id, 'release', `Your reservation for ${rows[0].seat_code} was released because the desk check-in window expired.`);
      await connection.commit();
      return res.status(409).json({ error: 'The desk check-in window has expired; this seat has been released.' });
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
    await connection.query("UPDATE seats SET status = 'available' WHERE seat_id = ?", [rows[0].seat_id]);
    await connection.query('UPDATE checkins SET checkout_time = NOW() WHERE booking_id = ? AND checkout_time IS NULL', [req.params.id]);
    await audit(connection, req.user.userId, 'DESK_CHECKOUT', 'bookings', req.params.id, rows[0].seat_code);
    await connection.commit();
    res.json({ message: 'Student checked out successfully.' });
  } catch (error) {
    await connection.rollback();
    res.status(error.status || 500).json({ error: error.message || 'Could not check out this student.' });
  } finally { connection.release(); }
});

module.exports = router;
