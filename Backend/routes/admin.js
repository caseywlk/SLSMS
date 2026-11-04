const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { requireRole, verifyToken } = require('../middleware/auth');
const QRCode = require('qrcode');
const { audit, awayAllowance, bookingRules, createImmediateBooking, defaults, notify, settings, syncSeatStatus, CAMERA_STALE_SECONDS, QUEUE_WINDOW_SQL, RESTORE_MINUTES, WANTING_SQL } = require('../services/library');
const { buildReport } = require('../services/reports');
const { checkEmail, checkRegNumber } = require('../services/identity');

// Compares what each camera sees with what the bookings say. Returns a check code per seat.
function verifySeat(row, rules) {
  if (Number(row.secondsSinceSeen) > CAMERA_STALE_SECONDS) return { result: 'offline', check: 'camera_offline' };
  const occupied = Boolean(Number(row.isOccupied));
  if (row.seatStatus === 'out_of_service') return occupied ? { result: 'alert', check: 'out_of_service_occupied' } : { result: 'confirmed', check: 'out_of_service_empty' };
  if (row.bookingStatus === 'active') {
    if (occupied) return { result: 'confirmed', check: 'checked_in_present' };
    return Number(row.secondsAbsent) >= awayAllowance(row.wanting, rules) * 60 ? { result: 'alert', check: 'checked_in_absent' } : { result: 'away', check: 'checked_in_away' };
  }
  if (row.queuedStatus === 'upcoming') return occupied ? { result: 'alert', check: 'reserved_occupied' } : { result: 'confirmed', check: 'reserved_waiting' };
  return occupied ? { result: 'alert', check: 'unbooked_occupied' } : { result: 'confirmed', check: 'available_empty' };
}

const router = express.Router();
const seatFields = 'seat_id AS id, seat_code AS code, section, floor, has_socket AS socket, seat_type AS type, layout_zone AS zone, layout_style AS layoutStyle, layout_row AS layoutRow, layout_side AS layoutSide, layout_position AS layoutPosition, status';
const bookingFields = `b.booking_id AS id, b.seat_id AS seatId, b.created_at AS createdAt, b.session_start AS sessionStart, b.session_end AS sessionEnd, b.status, b.checkin_warning_sent AS checkinWarningSent, COALESCE(b.hold_from, b.created_at) AS holdFrom, b.extended_minutes AS extendedMinutes, EXISTS (SELECT 1 FROM bookings n WHERE n.seat_id = b.seat_id AND n.status = 'upcoming' AND n.booking_id <> b.booking_id AND COALESCE(n.hold_from, n.created_at) <= TIMESTAMPADD(MINUTE, ${QUEUE_WINDOW_SQL}, b.session_end)) AS nextBooked, b.session_limit_minutes AS sessionLimitMinutes, b.requested_minutes AS requestedMinutes, s.seat_code AS seatCode, s.section, s.floor, u.user_id AS studentId, u.student_id AS registrationNumber, u.full_name AS studentName, u.email AS studentEmail`;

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
        TIMESTAMPDIFF(SECOND, GREATEST(c.state_since, COALESCE(b.session_start, c.state_since), COALESCE(b.away_reset_at, c.state_since)), NOW()) AS secondsAbsent,
        ${WANTING_SQL('s.seat_id')} AS wanting,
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
      return { seatId: row.seatId, seatCode: row.seatCode, floor: row.floor, cameraName: row.cameraName, lastSeen: row.lastSeen, confidence: row.confidence === null ? null : Number(row.confidence), result, check, seconds: Number(check.startsWith('checked_in') ? row.secondsAbsent : row.secondsInState), allowanceMinutes: awayAllowance(row.wanting, rules), studentName: bookedStudent || null, registrationNumber: bookedRegistration || null };
    });
    // Sessions ended automatically because the student was away; reception can restore them for a short time.
    const [autoCheckouts] = await db.query(`SELECT b.booking_id AS bookingId, b.seat_id AS seatId, s.seat_code AS seatCode, u.user_id AS studentId, u.full_name AS studentName, u.student_id AS registrationNumber, b.auto_checkout_at AS endedAt, TIMESTAMPDIFF(SECOND, NOW(), TIMESTAMPADD(MINUTE, ${RESTORE_MINUTES}, b.auto_checkout_at)) AS secondsToRestore FROM bookings b JOIN seats s ON s.seat_id = b.seat_id JOIN users u ON u.user_id = b.user_id WHERE b.status = 'completed' AND b.auto_checkout_at >= NOW() - INTERVAL ${RESTORE_MINUTES} MINUTE ORDER BY b.auto_checkout_at DESC`);
    const count = (result) => seats.filter((seat) => seat.result === result).length;
    res.json({ seats, summary: { covered: seats.length, confirmed: count('confirmed'), alerts: count('alert'), away: count('away'), offline: count('offline') }, absenceMinutes: rules.awayQuiet, awayRule: { quiet: rules.awayQuiet, some: rules.awaySome, busy: rules.awayBusy }, autoCheckouts });
  } catch (error) { next(error); }
});

// Undo an automatic "away" check-out: the session continues as before, if the seat has not been given to anyone else.
router.post('/bookings/:id/restore', verifyToken, requireRole('librarian', 'admin'), async (req, res) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [[booking]] = await connection.query(`SELECT b.*, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.booking_id = ? AND b.status = 'completed' AND b.auto_checkout_at >= NOW() - INTERVAL ${RESTORE_MINUTES} MINUTE FOR UPDATE`, [req.params.id]);
    if (!booking) throw Object.assign(new Error(`Only sessions ended automatically in the last ${RESTORE_MINUTES} minutes can be restored.`), { status: 400 });
    if (String(booking.auto_checkout_end) <= String((await connection.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS now"))[0][0].now)) throw Object.assign(new Error('This session would have ended by now anyway.'), { status: 409 });
    const [[taken]] = await connection.query(`SELECT COUNT(*) AS n FROM bookings WHERE seat_id = ? AND booking_id <> ? AND (status = 'active' OR (status = 'upcoming' AND COALESCE(hold_from, created_at) <= TIMESTAMPADD(MINUTE, ${QUEUE_WINDOW_SQL}, NOW()))) FOR UPDATE`, [booking.seat_id, booking.booking_id]);
    if (Number(taken.n)) throw Object.assign(new Error(`${booking.seat_code} has already been given to another student. Help the student find another seat instead.`), { status: 409 });
    const [[busy]] = await connection.query("SELECT COUNT(*) AS n FROM bookings WHERE user_id = ? AND status IN ('upcoming', 'active') FOR UPDATE", [booking.user_id]);
    if (Number(busy.n)) throw Object.assign(new Error('The student already has another booking.'), { status: 409 });
    await connection.query("UPDATE bookings SET status = 'active', session_end = auto_checkout_end, auto_checkout_at = NULL, auto_checkout_end = NULL, away_reset_at = NOW(), away_warned_for = NULL WHERE booking_id = ?", [booking.booking_id]);
    await connection.query('UPDATE checkins SET checkout_time = NULL WHERE booking_id = ? ORDER BY checkin_id DESC LIMIT 1', [booking.booking_id]);
    await connection.query('DELETE FROM notifications WHERE booking_id = ? AND type = \'reminder\' AND is_read = 0', [booking.booking_id]);
    await syncSeatStatus(connection, booking.seat_id);
    await notify(connection, booking.user_id, booking.booking_id, 'confirmation', `Reception restored your session at ${booking.seat_code}. Your session ends at ${String(booking.auto_checkout_end).slice(11, 16)} as before.`);
    await audit(connection, req.user.userId, 'SESSION_RESTORED', 'bookings', booking.booking_id, booking.seat_code);
    await connection.commit();
    res.json({ message: `Session at ${booking.seat_code} restored.` });
  } catch (error) {
    await connection.rollback();
    res.status(error.status || 500).json({ error: error.message || 'Could not restore this session.' });
  } finally { connection.release(); }
});

// Printable QR codes: one per seat, opening the app at that seat ("scan to check in / out").
router.get('/seats/qr', verifyToken, requireRole('admin'), async (req, res, next) => {
  try {
    const base = `${req.protocol}://${req.get('host')}`;
    const floor = Number(req.query.floor) || null;
    const [seats] = await db.query(`SELECT seat_code AS code, floor, layout_zone AS zone, seat_type AS type FROM seats WHERE is_enabled = 1 ${floor ? 'AND floor = ?' : ''} ORDER BY floor, seat_code`, floor ? [floor] : []);
    for (const seat of seats) {
      seat.url = `${base}/?seat=${encodeURIComponent(seat.code)}`;
      seat.svg = await QRCode.toString(seat.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    }
    res.json({ seats });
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
    const holdFrom = req.body.holdFrom && req.body.holdFrom !== 'now' ? req.body.holdFrom : null;
    const booking = await createImmediateBooking({ studentId, seatId, performedByUserId: req.user.userId, source: 'desk', holdFrom, durationMinutes: req.body.durationMinutes ?? null });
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
    if (bookings.length) await connection.query('UPDATE checkins SET checkout_time = NOW() WHERE checkout_time IS NULL AND booking_id IN (?)', [bookings.map((booking) => booking.booking_id)]);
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
router.post('/users', verifyToken, requireRole('admin'), async (req, res, next) => { try { const { fullName, email, password, role = 'Staff', studentId = null } = req.body; if (!fullName || !email || !password) return res.status(400).json({ error: 'Name, email, and password are required.' }); let cleanEmail; try { cleanEmail = checkEmail(email); } catch (error) { return res.status(400).json({ error: error.message }); } if (password.length < 8) return res.status(400).json({ error: 'The password needs at least 8 characters.' }); const [taken] = await db.query('SELECT user_id FROM users WHERE email = ?', [cleanEmail]); if (taken.length) return res.status(409).json({ error: 'An account with this email already exists.' }); const [result] = await db.query('INSERT INTO users (student_id, full_name, email, password_hash, role, is_active, created_at) VALUES (?, ?, ?, ?, ?, 1, NOW())', [studentId, fullName, cleanEmail, await bcrypt.hash(password, 12), role === 'Admin' ? 'Admin' : 'Staff']); res.status(201).json({ id: result.insertId }); } catch (error) { next(error); } });
// ---------- User management (admin) ----------
const ROLE_VALUES = { student: 'Student', librarian: 'Staff', staff: 'Staff', admin: 'Admin' };
const userError = (message, status = 400) => Object.assign(new Error(message), { status });

// Ends a user's current and future bookings so their seats free up (used when deactivating or deleting).
async function releaseUserBookings(connection, userId, actorId, reason) {
  const [bookings] = await connection.query("SELECT b.booking_id, b.seat_id, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.user_id = ? AND b.status IN ('upcoming', 'active') FOR UPDATE", [userId]);
  for (const booking of bookings) {
    await connection.query("UPDATE bookings SET status = 'cancelled' WHERE booking_id = ?", [booking.booking_id]);
    await syncSeatStatus(connection, booking.seat_id);
    await audit(connection, actorId, 'BOOKING_CANCELLED', 'bookings', booking.booking_id, `${booking.seat_code} (${reason})`);
  }
  return bookings.length;
}

async function withUser(req, res, work) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [[user]] = await connection.query('SELECT * FROM users WHERE user_id = ? FOR UPDATE', [req.params.id]);
    if (!user) throw userError('User not found.', 404);
    const result = await work(connection, user);
    await connection.commit();
    res.json(result);
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'That email or registration number is already used by another account.' });
    res.status(error.status || 500).json({ error: error.message || 'Could not update this account.' });
  } finally { connection.release(); }
}

// Edit name, email, registration number and role.
router.put('/users/:id', verifyToken, requireRole('admin'), (req, res) => withUser(req, res, async (connection, user) => {
  const fullName = String(req.body.fullName || '').trim();
  const role = ROLE_VALUES[String(req.body.role || '').toLowerCase()] || user.role;
  if (!fullName) throw userError('Name is required.');
  const email = checkEmail(req.body.email);
  // Students must keep a valid registration number; staff numbers (e.g. STAFF-001) are free-form.
  const rawId = String(req.body.studentId || '').trim();
  const studentId = role === 'Student' ? checkRegNumber(rawId) : rawId || null;
  const [taken] = await connection.query('SELECT user_id FROM users WHERE (email = ? OR (? IS NOT NULL AND student_id = ?)) AND user_id != ?', [email, studentId, studentId, user.user_id]);
  if (taken.length) throw userError('That email or registration number is already used by another account.', 409);
  if (Number(user.user_id) === Number(req.user.userId) && role !== 'Admin') throw userError('You cannot remove your own administrator role.');
  await connection.query('UPDATE users SET full_name = ?, email = ?, student_id = ?, role = ? WHERE user_id = ?', [fullName, email, studentId, role, user.user_id]);
  await audit(connection, req.user.userId, 'USER_UPDATED', 'users', user.user_id, `${email} (${role})`);
  return { message: 'Account updated.' };
}));

// Deactivate (cannot sign in; current bookings are cancelled) or reactivate.
router.patch('/users/:id/status', verifyToken, requireRole('admin'), (req, res) => withUser(req, res, async (connection, user) => {
  const active = Boolean(req.body.isActive);
  if (!active && Number(user.user_id) === Number(req.user.userId)) throw userError('You cannot deactivate your own account.');
  const released = active ? 0 : await releaseUserBookings(connection, user.user_id, req.user.userId, 'account deactivated');
  await connection.query('UPDATE users SET is_active = ? WHERE user_id = ?', [active ? 1 : 0, user.user_id]);
  await audit(connection, req.user.userId, active ? 'USER_REACTIVATED' : 'USER_DEACTIVATED', 'users', user.user_id, user.email);
  return { message: active ? 'Account reactivated.' : `Account deactivated${released ? `; ${released} booking${released === 1 ? '' : 's'} cancelled` : ''}.` };
}));

// Set a new password chosen by the administrator.
router.post('/users/:id/password', verifyToken, requireRole('admin'), (req, res) => withUser(req, res, async (connection, user) => {
  const password = String(req.body.password || '');
  if (password.length < 8) throw userError('The new password needs at least 8 characters.');
  await connection.query('UPDATE users SET password_hash = ? WHERE user_id = ?', [await bcrypt.hash(password, 12), user.user_id]);
  await audit(connection, req.user.userId, 'PASSWORD_RESET', 'users', user.user_id, user.email);
  return { message: 'Password changed.' };
}));

// Delete: accounts with history are anonymised (personal details removed, sign-in blocked, records kept for reports);
// accounts with no history are removed completely.
router.delete('/users/:id', verifyToken, requireRole('admin'), (req, res) => withUser(req, res, async (connection, user) => {
  if (Number(user.user_id) === Number(req.user.userId)) throw userError('You cannot delete your own account.');
  const [[history]] = await connection.query('SELECT (SELECT COUNT(*) FROM bookings WHERE user_id = ?) + (SELECT COUNT(*) FROM checkins WHERE checked_in_by = ?) + (SELECT COUNT(*) FROM audit_logs WHERE user_id = ?) + (SELECT COUNT(*) FROM seat_feedback WHERE user_id = ?) AS records', [user.user_id, user.user_id, user.user_id, user.user_id]);
  if (Number(history.records)) {
    await releaseUserBookings(connection, user.user_id, req.user.userId, 'account deleted');
    await connection.query("UPDATE users SET full_name = 'Deleted user', email = ?, student_id = NULL, password_hash = ?, is_active = 0 WHERE user_id = ?", [`deleted-${user.user_id}@removed.invalid`, await bcrypt.hash(`${Date.now()}-${Math.random()}`, 12), user.user_id]);
    await connection.query('DELETE FROM notifications WHERE user_id = ?', [user.user_id]);
    await audit(connection, req.user.userId, 'USER_ANONYMISED', 'users', user.user_id, 'personal details removed; booking history kept');
    return { message: 'Account deleted. Personal details were removed; anonymous booking history is kept for reports.' };
  }
  await connection.query('DELETE FROM notifications WHERE user_id = ?', [user.user_id]);
  await connection.query('DELETE FROM user_preferences WHERE user_id = ?', [user.user_id]);
  await connection.query('DELETE FROM users WHERE user_id = ?', [user.user_id]);
  await audit(connection, req.user.userId, 'USER_DELETED', 'users', user.user_id, user.email);
  return { message: 'Account deleted.' };
}));

router.get('/reports', verifyToken, requireRole('librarian', 'admin'), async (req, res, next) => { try { res.json(await buildReport(Number(req.query.days) || 30)); } catch (error) { next(error); } });
router.get('/settings', verifyToken, requireRole('admin'), async (req, res, next) => { try { res.json({ settings: await settings() }); } catch (error) { next(error); } });
// Only known settings, with sensible values, can be saved (a typo in a time or number would otherwise break bookings).
function checkSetting(key, value) {
  const text = String(value ?? '').trim();
  if (!Object.prototype.hasOwnProperty.call(defaults, key)) throw userError(`Unknown setting: ${key}.`);
  if (['library_open', 'library_open_sunday', 'library_close'].includes(key)) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) throw userError('Opening and closing times must look like 07:00 or 22:30.');
    return text;
  }
  if (['allow_weekend_bookings', 'notifications_enabled'].includes(key)) return text === 'true' ? 'true' : 'false';
  if (key === 'library_networks') return text.slice(0, 255);
  if (key === 'survey_busy_hours') {
    let survey;
    try { survey = JSON.parse(text); } catch { throw userError('The survey hours could not be read.'); }
    if (!survey || typeof survey !== 'object' || Array.isArray(survey)) throw userError('The survey hours could not be read.');
    const clean = {};
    for (const [hour, share] of Object.entries(survey)) if (/^\d{1,2}$/.test(hour) && Number(hour) < 24) clean[Number(hour)] = Math.min(100, Math.max(0, Math.round(Number(share) || 0)));
    return JSON.stringify(clean);
  }
  const number = Number(text);
  if (!Number.isInteger(number) || number < 1 || number > 600) throw userError(`${key.replace(/_/g, ' ')} must be a whole number of minutes from 1 to 600.`);
  return String(number);
}

router.put('/settings', verifyToken, requireRole('admin'), async (req, res, next) => {
  try {
    const entries = Object.entries(req.body.settings || {}).map(([key, value]) => [key, checkSetting(key, value)]);
    const merged = { ...await settings(), ...Object.fromEntries(entries) };
    if (Number(merged.session_min_minutes) > Number(merged.session_max_minutes)) throw userError('The shortest session cannot be longer than the longest session.');
    for (const [key, value] of entries) await db.query('INSERT INTO system_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', [key, value]);
    await audit(db, req.user.userId, 'SETTINGS_UPDATED', 'system_settings', null, entries.map(([key]) => key).join(', ').slice(0, 250));
    res.json({ settings: await settings() });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

module.exports = router;
