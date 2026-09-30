const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { buildFloorPlanSeats } = require('./floorPlan');

const defaults = {
  session_duration_minutes: '120',
  arrival_window_minutes: '15',
  release_warning_minutes: '10',
  session_warning_minutes: '15',
  extension_window_minutes: '10',
  max_extension_minutes: '120',
  camera_absence_minutes: '10',
  library_open: '07:00',
  library_close: '22:00',
  allow_weekend_bookings: 'true',
  notifications_enabled: 'true'
};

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
    maxExtension: minutes(config.max_extension_minutes, 120),
    // How long a checked-in student may be away from their seat before the camera check flags it.
    cameraAbsence: minutes(config.camera_absence_minutes, 10)
  };
}

// Derives a seat's status from its bookings: an active session keeps it occupied (or almost free),
// a waiting reservation keeps it booked, otherwise it is available.
async function syncSeatStatus(connection, seatId) {
  const [[seat]] = await connection.query('SELECT status FROM seats WHERE seat_id = ? FOR UPDATE', [seatId]);
  if (!seat || seat.status === 'out_of_service') return;
  const [bookings] = await connection.query("SELECT status FROM bookings WHERE seat_id = ? AND status IN ('upcoming', 'active')", [seatId]);
  const status = bookings.some((booking) => booking.status === 'active')
    ? (['occupied', 'almostfree'].includes(seat.status) ? seat.status : 'occupied')
    : bookings.length ? 'booked' : 'available';
  if (status !== seat.status) await connection.query('UPDATE seats SET status = ? WHERE seat_id = ?', [status, seatId]);
}

// Tells the student queued for a seat that it is now free to check in.
async function notifyNextInQueue(connection, seatId) {
  const [next] = await connection.query("SELECT b.booking_id, b.user_id, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.seat_id = ? AND b.status = 'upcoming' LIMIT 1", [seatId]);
  if (next.length) await notify(connection, next[0].user_id, next[0].booking_id, 'alert', `Seat ${next[0].seat_code} is free now. Go to the library desk to check in.`);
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
  await db.query('CREATE TABLE IF NOT EXISTS system_settings (setting_key VARCHAR(80) PRIMARY KEY, setting_value VARCHAR(255) NOT NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)');
  await db.query('CREATE TABLE IF NOT EXISTS user_preferences (user_id INT NOT NULL PRIMARY KEY, pomodoro_enabled TINYINT(1) NOT NULL DEFAULT 0, focus_minutes SMALLINT NOT NULL DEFAULT 25, break_minutes SMALLINT NOT NULL DEFAULT 5, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, CONSTRAINT fk_user_preferences_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE)');
  await db.query('CREATE TABLE IF NOT EXISTS camera_observations (observation_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, camera_name VARCHAR(100) NOT NULL, seat_id INT NOT NULL, is_occupied TINYINT(1) NOT NULL, confidence DECIMAL(5,4) NULL, observed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX idx_camera_observations_seat_time (seat_id, observed_at), CONSTRAINT fk_camera_observations_seat FOREIGN KEY (seat_id) REFERENCES seats(seat_id) ON DELETE CASCADE)');
  // One-time move of the almost-free window from the old 20-minute default to 15, matching "reserve next".
  const [migration] = await db.query("INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES ('migration_reserve_next', 'done')");
  if (migration.affectedRows) await db.query("UPDATE system_settings SET setting_value = '15' WHERE setting_key = 'session_warning_minutes' AND setting_value = '20'");
  await db.query('CREATE TABLE IF NOT EXISTS camera_seat_state (seat_id INT NOT NULL PRIMARY KEY, camera_name VARCHAR(100) NOT NULL, is_occupied TINYINT(1) NOT NULL, confidence DECIMAL(5,4) NULL, state_since DATETIME NOT NULL, last_seen DATETIME NOT NULL, CONSTRAINT fk_camera_seat_state_seat FOREIGN KEY (seat_id) REFERENCES seats(seat_id) ON DELETE CASCADE)');
  // Cameras used to mark unbooked seats occupied; seat status now comes from bookings only, so undo any leftovers.
  await db.query("UPDATE seats s SET s.status = 'available' WHERE s.status IN ('occupied', 'almostfree', 'booked') AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.seat_id = s.seat_id AND b.status IN ('upcoming', 'active'))");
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

async function createImmediateBooking({ studentId, seatId, performedByUserId, source = 'student' }) {
  const rules = bookingRules(await settings());
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();
    const [students] = await connection.query("SELECT user_id, full_name FROM users WHERE user_id = ? AND role = 'Student' AND is_active = 1 FOR UPDATE", [studentId]);
    const [seats] = await connection.query('SELECT * FROM seats WHERE seat_id = ? AND is_enabled = 1 FOR UPDATE', [seatId]);
    const [existing] = await connection.query("SELECT b.booking_id, b.status, b.seat_id, b.session_end, TIMESTAMPDIFF(SECOND, NOW(), b.session_end) AS seconds_left, EXISTS (SELECT 1 FROM bookings n WHERE n.seat_id = b.seat_id AND n.status = 'upcoming' AND n.user_id <> b.user_id) AS seat_taken FROM bookings b WHERE b.user_id = ? AND b.status IN ('upcoming', 'active') FOR UPDATE", [studentId]);
    const [seatBookings] = await connection.query("SELECT status, session_end, session_end <= TIMESTAMPADD(MINUTE, ?, NOW()) AS in_window FROM bookings WHERE seat_id = ? AND status IN ('upcoming', 'active') FOR UPDATE", [rules.sessionWarning, seatId]);
    if (!students.length) throw Object.assign(new Error('An active student account is required.'), { status: 404 });
    // A checked-in student whose seat is reserved next may book another seat in the final minutes, to keep studying.
    const current = existing.find((booking) => booking.status === 'active');
    const moving = Boolean(existing.length === 1 && current && Number(current.seat_taken) && Number(current.seconds_left) > 0 && Number(current.seconds_left) <= rules.extensionWindow * 60 && Number(current.seat_id) !== Number(seatId));
    if (existing.length && !moving) {
      const reason = existing.length > 1 ? 'You already have your next seat reserved.'
        : current && Number(current.seat_id) === Number(seatId) ? 'This is your current seat.'
        : current && Number(current.seat_taken) ? `You can book another seat during the last ${rules.extensionWindow} minutes of your session.`
        : current ? `You already have a checked-in session. You can move to another seat only after someone reserves your seat next, during your last ${rules.extensionWindow} minutes.`
        : 'This student already has an active reservation.';
      throw Object.assign(new Error(reason), { status: 409 });
    }
    // A seat in its almost-free window can be reserved next, once, for when the current session ends.
    const active = seatBookings.find((booking) => booking.status === 'active');
    const reserveNext = Boolean(seats.length && active && Number(active.in_window) && seatBookings.length === 1 && seats[0].status !== 'out_of_service');
    if (!seats.length || (!reserveNext && (seats[0].status !== 'available' || seatBookings.length))) throw Object.assign(new Error('This seat is no longer available.'), { status: 409 });
    const [[{ now }]] = await connection.query('SELECT NOW() AS now');
    // The hold starts when the seat frees and, for a student moving seats, when their current session ends.
    const holdFrom = [now, reserveNext ? active.session_end : now, moving ? current.session_end : now].sort().pop();
    const [result] = await connection.query("INSERT INTO bookings (session_start, session_end, status, created_at, hold_from, user_id, seat_id, checkin_warning_sent, session_warning_sent) VALUES (?, TIMESTAMPADD(MINUTE, ?, ?), 'upcoming', NOW(), ?, ?, ?, 0, 0)", [holdFrom, rules.sessionDuration + rules.arrivalWindow, holdFrom, holdFrom, studentId, seatId]);
    const [[storedBooking]] = await connection.query('SELECT session_start AS sessionStart, session_end AS sessionEnd, created_at AS createdAt, hold_from AS holdFrom FROM bookings WHERE booking_id = ?', [result.insertId]);
    if (!reserveNext) await connection.query("UPDATE seats SET status = 'booked' WHERE seat_id = ?", [seatId]);
    await notify(connection, studentId, result.insertId, 'confirmation', moving
      ? `Seat ${seats[0].seat_code} is reserved for you from ${String(holdFrom).slice(11, 16)}. When your current session ends, check in at the library desk within ${rules.arrivalWindow} minutes to move.`
      : reserveNext
      ? `Seat ${seats[0].seat_code} is reserved for you next. It frees at ${String(holdFrom).slice(11, 16)}; then check in with library staff within ${rules.arrivalWindow} minutes.`
      : `Seat ${seats[0].seat_code} is reserved now. Check in with library staff within ${rules.arrivalWindow} minutes. Your ${rules.sessionDuration}-minute study session starts when reception checks you in.`);
    await audit(connection, performedByUserId || studentId, source === 'desk' ? 'DESK_BOOKING_CREATED' : 'BOOKING_CREATED', 'bookings', result.insertId, `${seats[0].seat_code}${moving ? ' (moving seats)' : reserveNext ? ' (reserved next)' : ''}`);
    await connection.commit();
    return { id: result.insertId, seatId, seatCode: seats[0].seat_code, section: seats[0].section, floor: seats[0].floor, studentName: students[0].full_name, sessionStart: storedBooking.sessionStart, sessionEnd: storedBooking.sessionEnd, createdAt: storedBooking.createdAt, holdFrom: storedBooking.holdFrom, reservedNext: reserveNext, moving, extendedMinutes: 0, status: 'upcoming', rules };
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
      await notify(connection, booking.user_id, booking.booking_id, 'alert', `Please check in at the library desk within ${rules.releaseWarning} minutes. Your reservation for ${booking.seat_code} will otherwise be released.`);
    }
    const [expired] = await connection.query(`SELECT booking_id, user_id, seat_id FROM bookings WHERE status = 'upcoming' AND DATE_ADD(COALESCE(hold_from, created_at), INTERVAL ${holdMinutes} MINUTE) <= NOW() FOR UPDATE`);
    for (const booking of expired) {
      await connection.query("UPDATE bookings SET status = 'no-show' WHERE booking_id = ?", [booking.booking_id]);
      await syncSeatStatus(connection, booking.seat_id);
      await notify(connection, booking.user_id, booking.booking_id, 'release', `Your reservation was released because check-in was not completed within ${holdMinutes} minutes.`);
    }
    const [sessionsNearEnd] = await connection.query(`SELECT b.booking_id, b.user_id, b.seat_id, s.seat_code FROM bookings b JOIN seats s ON s.seat_id = b.seat_id WHERE b.status = 'active' AND b.session_warning_sent = 0 AND b.session_end > NOW() AND b.session_end <= TIMESTAMPADD(MINUTE, ?, NOW()) FOR UPDATE`, [rules.sessionWarning]);
    for (const booking of sessionsNearEnd) {
      await connection.query('UPDATE bookings SET session_warning_sent = 1 WHERE booking_id = ?', [booking.booking_id]);
      await connection.query("UPDATE seats SET status = 'almostfree' WHERE seat_id = ? AND status = 'occupied'", [booking.seat_id]);
      await notify(connection, booking.user_id, booking.booking_id, 'alert', `Your session at ${booking.seat_code} ends in about ${rules.sessionWarning} minutes. Other students can now reserve this seat next. If nobody does, you can add up to ${rules.maxExtension} more minutes during the last ${rules.extensionWindow} minutes.`);
    }
    const [finished] = await connection.query("SELECT booking_id, seat_id FROM bookings WHERE status = 'active' AND session_end <= NOW() FOR UPDATE");
    for (const booking of finished) {
      await connection.query("UPDATE bookings SET status = 'completed' WHERE booking_id = ?", [booking.booking_id]);
      await syncSeatStatus(connection, booking.seat_id);
      await notifyNextInQueue(connection, booking.seat_id);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = { audit, bookingRules, bootstrapDatabase, createImmediateBooking, defaults, maintainBookings, notify, notifyNextInQueue, portalRole, settings, syncSeatStatus };
