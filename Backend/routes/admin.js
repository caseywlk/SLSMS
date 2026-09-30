const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { requireRole, verifyToken } = require('../middleware/auth');
const { audit, bookingRules, createImmediateBooking, notify, settings } = require('../services/library');

// A camera that has not reported for this long is treated as offline rather than as "seat empty".
const CAMERA_STALE_SECONDS = 180;

// Compares what each camera sees with what the bookings say. Returns a check code per seat.
function verifySeat(row, rules) {
  if (Number(row.secondsSinceSeen) > CAMERA_STALE_SECONDS) return { result: 'offline', check: 'camera_offline' };
  const occupied = Boolean(Number(row.isOccupied));
  if (row.seatStatus === 'out_of_service') return occupied ? { result: 'alert', check: 'out_of_service_occupied' } : { result: 'confirmed', check: 'out_of_service_empty' };
  if (row.bookingStatus === 'active') {
    if (occupied) return { result: 'confirmed', check: 'checked_in_present' };
    return Number(row.secondsAbsent) >= rules.cameraAbsence * 60 ? { result: 'alert', check: 'checked_in_absent' } : { result: 'away', check: 'checked_in_away' };
  }
  if (row.queuedStatus === 'upcoming') return occupied ? { result: 'alert', check: 'reserved_occupied' } : { result: 'confirmed', check: 'reserved_waiting' };
  return occupied ? { result: 'alert', check: 'unbooked_occupied' } : { result: 'confirmed', check: 'available_empty' };
}

const router = express.Router();
const seatFields = 'seat_id AS id, seat_code AS code, section, floor, has_socket AS socket, seat_type AS type, layout_zone AS zone, layout_style AS layoutStyle, layout_row AS layoutRow, layout_side AS layoutSide, layout_position AS layoutPosition, status';
const bookingFields = "b.booking_id AS id, b.seat_id AS seatId, b.created_at AS createdAt, b.session_start AS sessionStart, b.session_end AS sessionEnd, b.status, b.checkin_warning_sent AS checkinWarningSent, COALESCE(b.hold_from, b.created_at) AS holdFrom, b.extended_minutes AS extendedMinutes, EXISTS (SELECT 1 FROM bookings n WHERE n.seat_id = b.seat_id AND n.status = 'upcoming' AND n.booking_id <> b.booking_id) AS nextBooked, s.seat_code AS seatCode, s.section, s.floor, u.user_id AS studentId, u.student_id AS registrationNumber, u.full_name AS studentName, u.email AS studentEmail";

router.get('/seats', verifyToken, requireRole('librarian', 'admin'), async (req, res, next) => {
  try {
    const [seats] = await db.query(`SELECT ${seatFields} FROM seats WHERE is_enabled = 1 ORDER BY floor, seat_code`);
    const counts = seats.reduce((result, seat) => ({ ...result, [seat.status]: (result[seat.status] || 0) + 1 }), {});
    res.json({ seats, counts });
  } catch (error) { next(error); }
});

router.get('/verification', verifyToken, requireRole('librarian', 'admin'), async (req, res, next) => {
  try {
    const rules = bookingRules(await settings());
    const [rows] = await db.query(`SELECT s.seat_id AS seatId, s.seat_code AS seatCode, s.floor, s.status AS seatStatus, c.camera_name AS cameraName, c.is_occupied AS isOccupied, c.confidence, c.last_seen AS lastSeen,
        TIMESTAMPDIFF(SECOND, c.last_seen, NOW()) AS secondsSinceSeen,
        TIMESTAMPDIFF(SECOND, c.state_since, NOW()) AS secondsInState,
        TIMESTAMPDIFF(SECOND, GREATEST(c.state_since, COALESCE(b.session_start, c.state_since)), NOW()) AS secondsAbsent,
        b.status AS bookingStatus, u.full_name AS studentName, u.student_id AS registrationNumber,
        n.status AS queuedStatus, nu.full_name AS queuedName, nu.student_id AS queuedRegistrationNumber
      FROM camera_seat_state c
      JOIN seats s ON s.seat_id = c.seat_id AND s.is_enabled = 1
      LEFT JOIN bookings b ON b.seat_id = s.seat_id AND b.status = 'active'
      LEFT JOIN users u ON u.user_id = b.user_id
      LEFT JOIN bookings n ON n.seat_id = s.seat_id AND n.status = 'upcoming'
      LEFT JOIN users nu ON nu.user_id = n.user_id
      ORDER BY s.floor, s.seat_code`);
    const seats = rows.map((row) => {
      const { result, check } = verifySeat(row, rules);
      const bookedStudent = row.bookingStatus === 'active' ? row.studentName : row.queuedName;
      const bookedRegistration = row.bookingStatus === 'active' ? row.registrationNumber : row.queuedRegistrationNumber;
      return { seatId: row.seatId, seatCode: row.seatCode, floor: row.floor, cameraName: row.cameraName, lastSeen: row.lastSeen, confidence: row.confidence === null ? null : Number(row.confidence), result, check, seconds: Number(check.startsWith('checked_in') ? row.secondsAbsent : row.secondsInState), studentName: bookedStudent || null, registrationNumber: bookedRegistration || null };
    });
    const count = (result) => seats.filter((seat) => seat.result === result).length;
    res.json({ seats, summary: { covered: seats.length, confirmed: count('confirmed'), alerts: count('alert'), away: count('away'), offline: count('offline') }, absenceMinutes: rules.cameraAbsence });
  } catch (error) { next(error); }
});

router.get('/students', verifyToken, requireRole('librarian', 'admin'), async (req, res, next) => {
  try {
    const query = String(req.query.query || '').trim();
    if (query.length < 2) return res.status(400).json({ error: 'Enter at least two characters from the registration number, name, email, or seat code.' });
    const value = `%${query.toLowerCase()}%`;
    const [students] = await db.query("SELECT DISTINCT u.user_id AS id, u.student_id AS registrationNumber, u.full_name AS fullName, u.email FROM users u LEFT JOIN bookings b ON b.user_id = u.user_id AND b.status IN ('upcoming', 'active') LEFT JOIN seats s ON s.seat_id = b.seat_id WHERE u.role = 'Student' AND u.is_active = 1 AND (u.student_id = ? OR LOWER(u.student_id) LIKE ? OR LOWER(u.full_name) LIKE ? OR LOWER(u.email) LIKE ? OR UPPER(s.seat_code) = UPPER(?)) ORDER BY u.full_name LIMIT 12", [query, value, value, value, query]);
    res.json({ students });
  } catch (error) { next(error); }
});

router.get('/students/:id/booking', verifyToken, requireRole('librarian', 'admin'), async (req, res, next) => {
  try {
    const [rows] = await db.query(`SELECT ${bookingFields} FROM bookings b JOIN seats s ON s.seat_id = b.seat_id JOIN users u ON u.user_id = b.user_id WHERE b.user_id = ? AND b.status IN ('upcoming', 'active') ORDER BY b.status = 'active' DESC, b.session_start DESC`, [req.params.id]);
    // A student moving seats has a checked-in session plus the seat they are moving to.
    res.json({ booking: rows[0] || null, nextBooking: rows[0]?.status === 'active' ? rows.find((row) => row.status === 'upcoming') || null : null });
  } catch (error) { next(error); }
});

router.post('/bookings', verifyToken, requireRole('librarian', 'admin'), async (req, res, next) => {
  try {
    const studentId = Number(req.body.studentId);
    const seatId = Number(req.body.seatId);
    if (!studentId || !seatId) return res.status(400).json({ error: 'Select both a student and an available seat.' });
    const booking = await createImmediateBooking({ studentId, seatId, performedByUserId: req.user.userId, source: 'desk' });
    res.status(201).json({ booking });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || 'Could not create the desk reservation.' });
  }
});

router.post('/seats/:id/release', verifyToken, requireRole('librarian', 'admin'), async (req, res, next) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [seats] = await connection.query('SELECT * FROM seats WHERE seat_id = ? AND is_enabled = 1 FOR UPDATE', [req.params.id]);
    if (!seats.length) throw Object.assign(new Error('Seat not found.'), { status: 404 });
    if (seats[0].status === 'out_of_service') throw Object.assign(new Error('Return this seat to service before releasing it.'), { status: 400 });
    const [bookings] = await connection.query("SELECT booking_id, user_id FROM bookings WHERE seat_id = ? AND status IN ('upcoming', 'active') FOR UPDATE", [req.params.id]);
    await connection.query("UPDATE bookings SET status = 'cancelled' WHERE seat_id = ? AND status IN ('upcoming', 'active')", [req.params.id]);
    await connection.query("UPDATE seats SET status = 'available' WHERE seat_id = ?", [req.params.id]);
    for (const booking of bookings) await notify(connection, booking.user_id, booking.booking_id, 'release', `Your booking for ${seats[0].seat_code} was released by library staff.`);
    await audit(connection, req.user.userId, 'SEAT_RELEASED', 'seats', req.params.id, seats[0].seat_code);
    await connection.commit();
    res.json({ message: 'Seat released.' });
  } catch (error) {
    await connection.rollback();
    res.status(error.status || 500).json({ error: error.message || 'Could not release seat.' });
  } finally { connection.release(); }
});

router.patch('/seats/:id/status', verifyToken, requireRole('librarian', 'admin'), async (req, res, next) => {
  const status = String(req.body.status || '');
  if (!['available', 'out_of_service'].includes(status)) return res.status(400).json({ error: 'Only available and out-of-service states can be set manually.' });
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [seats] = await connection.query('SELECT * FROM seats WHERE seat_id = ? AND is_enabled = 1 FOR UPDATE', [req.params.id]);
    if (!seats.length) throw Object.assign(new Error('Seat not found.'), { status: 404 });
    const [bookings] = await connection.query("SELECT booking_id, user_id FROM bookings WHERE seat_id = ? AND status IN ('upcoming', 'active') FOR UPDATE", [req.params.id]);
    if (status === 'out_of_service') {
      await connection.query("UPDATE bookings SET status = 'cancelled' WHERE seat_id = ? AND status IN ('upcoming', 'active')", [req.params.id]);
      for (const booking of bookings) await notify(connection, booking.user_id, booking.booking_id, 'release', `Your booking for ${seats[0].seat_code} was released because the seat is out of service.`);
    }
    await connection.query('UPDATE seats SET status = ? WHERE seat_id = ?', [status, req.params.id]);
    await audit(connection, req.user.userId, status === 'out_of_service' ? 'SEAT_DISABLED' : 'SEAT_ENABLED', 'seats', req.params.id, seats[0].seat_code);
    await connection.commit();
    res.json({ message: status === 'out_of_service' ? 'Seat marked out of service.' : 'Seat returned to service.' });
  } catch (error) {
    await connection.rollback();
    res.status(error.status || 500).json({ error: error.message || 'Could not update seat.' });
  } finally { connection.release(); }
});

router.get('/users', verifyToken, requireRole('admin'), async (req, res, next) => { try { const [users] = await db.query('SELECT user_id AS id, student_id AS studentId, full_name AS fullName, email, role, is_active AS isActive, created_at AS createdAt FROM users ORDER BY created_at DESC'); res.json({ users }); } catch (error) { next(error); } });
router.post('/users', verifyToken, requireRole('admin'), async (req, res, next) => { try { const { fullName, email, password, role = 'Staff', studentId = null } = req.body; if (!fullName || !email || !password) return res.status(400).json({ error: 'Name, email, and password are required.' }); const [result] = await db.query('INSERT INTO users (student_id, full_name, email, password_hash, role, is_active, created_at) VALUES (?, ?, ?, ?, ?, 1, NOW())', [studentId, fullName, email.toLowerCase(), await bcrypt.hash(password, 12), role === 'Admin' ? 'Admin' : 'Staff']); res.status(201).json({ id: result.insertId }); } catch (error) { next(error); } });
router.get('/reports', verifyToken, requireRole('admin'), async (req, res, next) => { try { const [[summary]] = await db.query("SELECT COUNT(*) totalBookings, SUM(status = 'completed') completedBookings, SUM(status = 'no-show') noShows FROM bookings"); const [hours] = await db.query('SELECT HOUR(session_start) hour, COUNT(*) total FROM bookings GROUP BY HOUR(session_start) ORDER BY hour'); res.json({ summary, hours }); } catch (error) { next(error); } });
router.get('/settings', verifyToken, requireRole('admin'), async (req, res, next) => { try { res.json({ settings: await settings() }); } catch (error) { next(error); } });
router.put('/settings', verifyToken, requireRole('admin'), async (req, res, next) => { try { for (const [key, value] of Object.entries(req.body.settings || {})) await db.query('INSERT INTO system_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', [key, String(value)]); res.json({ settings: await settings() }); } catch (error) { next(error); } });

module.exports = router;
