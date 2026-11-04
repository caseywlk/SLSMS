// Messages, the away-from-seat allowance (warning, automatic check-out, restore), QR check-in at the seat, and reports.
const { run, setUp } = require('./helpers');

run('Messages, away from seat, QR check-in, reports', async (check) => {
  const { db, library, call, addStudent, seatId, seatStatus, librarian, tearDown } = await setUp('slsms_test_messages_away_qr');
  const [[adminRow]] = await db.query("SELECT user_id FROM users WHERE role = 'Admin' LIMIT 1");
  const admin = [adminRow.user_id, 'admin'];
  const [otherStaff] = await db.query("INSERT INTO users (student_id, full_name, email, password_hash, role, is_active, created_at) VALUES ('STAFF-T2', 'Second Librarian', 'second@test.mw', 'x', 'Staff', 1, NOW())");
  const librarian2 = [otherStaff.insertId, 'librarian'];
  const statusOf = async (id) => (await db.query('SELECT status FROM bookings WHERE booking_id = ?', [id]))[0][0].status;
  const camera = (code, occupied, minutesAgo) => db.query('INSERT INTO camera_seat_state (seat_id, camera_name, is_occupied, confidence, state_since, last_seen) VALUES ((SELECT seat_id FROM seats WHERE seat_code = ?), \'Test camera\', ?, 0.9, NOW() - INTERVAL ? MINUTE, NOW()) ON DUPLICATE KEY UPDATE is_occupied = VALUES(is_occupied), state_since = VALUES(state_since), last_seen = NOW()', [code, occupied ? 1 : 0, minutesAgo]);

  // ---------- Messages ----------
  const [a, b] = [await addStudent('MA'), await addStudent('MB')];
  let r = await call('POST', '/messages', [a, 'student'], { to: 'reception', body: 'Is the first floor open today?' });
  const threadA = r.body.threadId;
  check('a student writes to Reception', r.status === 201, r.body.error);
  r = await call('GET', '/messages', librarian);
  check('every librarian sees the conversation as unread', r.status === 200 && r.body.threads.some((t) => t.id === threadA && t.unread === 1));
  check('so does a second librarian', (await call('GET', '/messages', librarian2)).body.unread === 1);
  r = await call('GET', `/messages/threads/${threadA}`, librarian);
  check('opening it shows the message and marks it read', r.status === 200 && r.body.messages.length === 1 && (await call('GET', '/messages', librarian)).body.unread === 0);
  r = await call('POST', `/messages/threads/${threadA}`, librarian, { body: 'Yes, until 22:00.' });
  check('a librarian replies', r.status === 201);
  check('the student has one unread reply', (await call('GET', '/messages', [a, 'student'])).body.unread === 1);
  check('another student cannot read it', (await call('GET', `/messages/threads/${threadA}`, [b, 'student'])).status === 404);
  r = await call('POST', '/messages', librarian, { to: b, body: 'Please collect your bag from the desk.' });
  check('a librarian starts a conversation with a student', r.status === 201 && (await call('GET', '/messages', [b, 'student'])).body.unread === 1);
  r = await call('POST', '/messages', librarian, { to: 'admins', body: 'Socket at GF-020 is broken.' });
  const adminThread = r.body.threadId;
  check('a librarian writes to the administrators', r.status === 201 && (await call('GET', '/messages', admin)).body.threads.some((t) => t.id === adminThread));
  check('other librarians cannot read that conversation', (await call('GET', `/messages/threads/${adminThread}`, librarian2)).status === 404);
  check('a librarian cannot message another librarian directly', (await call('POST', '/messages', librarian, { to: librarian2[0], body: 'hi' })).status === 403);
  check('an admin can message a librarian', (await call('POST', '/messages', admin, { to: librarian2[0], body: 'Thanks for today.' })).status === 201);
  check('empty messages are refused', (await call('POST', `/messages/threads/${threadA}`, [a, 'student'], { body: '   ' })).status === 400);

  // ---------- Away from the seat ----------
  const c = await addStudent('AWAY');
  r = await call('POST', '/bookings', [c, 'student'], { seatId: await seatId('GF-050') });
  const idC = r.body.booking.id;
  await call('POST', `/bookings/${idC}/checkin`, librarian);
  await db.query('UPDATE bookings SET session_start = NOW() - INTERVAL 40 MINUTE WHERE booking_id = ?', [idC]);
  await camera('GF-050', false, 11);
  await library.maintainBookings();
  const warned = (await db.query("SELECT COUNT(*) AS n FROM notifications WHERE booking_id = ? AND message LIKE '%has not seen you%'", [idC]))[0][0].n;
  check('away 11 of 20 minutes (nobody else wants the seat): the student is warned', Number(warned) === 1 && (await statusOf(idC)) === 'active');
  await library.maintainBookings();
  check('the warning is sent only once', Number((await db.query("SELECT COUNT(*) AS n FROM notifications WHERE booking_id = ? AND message LIKE '%has not seen you%'", [idC]))[0][0].n) === 1);
  await camera('GF-050', false, 21);
  await library.maintainBookings();
  check('away 21 minutes: the session ends and the seat is freed', (await statusOf(idC)) === 'completed' && (await seatStatus('GF-050')) === 'available');
  check('reception is told', Number((await db.query("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND message LIKE '%checked out automatically%'", [librarian[0]]))[0][0].n) === 1);
  r = await call('GET', '/admin/verification', librarian);
  check('the dashboard lists it for undo', r.body.autoCheckouts.some((item) => item.bookingId === idC));
  r = await call('POST', `/admin/bookings/${idC}/restore`, librarian);
  check('a librarian restores the session', r.status === 200 && (await statusOf(idC)) === 'active' && (await seatStatus('GF-050')) === 'occupied', r.body.error);
  for (let i = 0; i < 3; i += 1) await db.query("INSERT INTO seat_demand_signals (seat_id, signal_type, created_at) VALUES (?, 'refused', NOW())", [await seatId('GF-050')]);
  await db.query('UPDATE bookings SET away_reset_at = NULL WHERE booking_id = ?', [idC]);
  await camera('GF-050', false, 11);
  await library.maintainBookings();
  check('when 3 people want the seat, 10 minutes away is enough to end the session', (await statusOf(idC)) === 'completed');

  // ---------- QR code at the seat ----------
  const d = await addStudent('QR');
  r = await call('GET', '/bookings/scan/GF-060', [d, 'student']);
  check('scanning without a booking explains what to do', r.status === 200 && r.body.actions.length === 0 && /do not have a booking/.test(r.body.message));
  r = await call('POST', '/bookings', [d, 'student'], { seatId: await seatId('GF-060') });
  const idD = r.body.booking.id;
  r = await call('GET', '/bookings/scan/GF-061', [d, 'student']);
  check('scanning the wrong seat points to the booked seat', r.body.actions.length === 0 && /not your seat.*GF-060/.test(r.body.message), r.body.message);
  await camera('GF-060', false, 1);
  r = await call('GET', '/bookings/scan/gf-060', [d, 'student']);
  check('scanning a reserved seat offers check-in', r.body.actions.includes('checkin'));
  r = await call('POST', '/bookings/scan/GF-060', [d, 'student'], { action: 'checkin' });
  check('check-in is refused when the camera sees nobody at the seat', r.status === 409 && /cannot see anyone/.test(r.body.error), r.body.error);
  await camera('GF-060', true, 0);
  r = await call('POST', '/bookings/scan/GF-060', [d, 'student'], { action: 'checkin' });
  check('check-in works when the camera sees the student', r.status === 200 && (await statusOf(idD)) === 'active', r.body.error);
  r = await call('POST', '/bookings/scan/GF-060', [d, 'student'], { action: 'back' });
  check("'I'm back' resets the away timer", r.status === 200 && (await db.query('SELECT away_reset_at FROM bookings WHERE booking_id = ?', [idD]))[0][0].away_reset_at !== null);
  r = await call('POST', '/bookings/scan/GF-060', [d, 'student'], { action: 'checkout' });
  check('scanning to check out ends the session', r.status === 200 && (await statusOf(idD)) === 'completed' && (await seatStatus('GF-060')) === 'available');

  const e = await addStudent('WIFI');
  r = await call('POST', '/bookings', [e, 'student'], { seatId: await seatId('GF-070') });
  const idE = r.body.booking.id;
  r = await call('GET', '/bookings/scan/GF-070', [e, 'student']);
  check('a seat without a camera says to use reception before check-in', r.body.actions.length === 0 && /reception desk/.test(r.body.message), r.body.message);
  r = await call('POST', '/bookings/scan/GF-070', [e, 'student'], { action: 'checkin' });
  check('a seat without a camera refuses self check-in', r.status === 409 && (await statusOf(idE)) === 'upcoming', r.body.error);
  await camera('GF-070', true, 0);
  await db.query('UPDATE camera_seat_state SET last_seen = NOW() - INTERVAL 10 MINUTE WHERE seat_id = ?', [await seatId('GF-070')]);
  r = await call('POST', '/bookings/scan/GF-070', [e, 'student'], { action: 'checkin' });
  check('a camera that has stopped reporting refuses self check-in', r.status === 409 && (await statusOf(idE)) === 'upcoming', r.body.error);
  r = await call('POST', `/bookings/${idE}/checkin`, librarian);
  check('reception can still check the student in', r.status === 200 && (await statusOf(idE)) === 'active', r.body.error);
  check('staff cannot use the student scan', (await call('POST', '/bookings/scan/GF-070', librarian, { action: 'checkout' })).status === 403);

  // ---------- Reports and QR sheet ----------
  r = await call('GET', '/admin/reports?days=30', librarian);
  check('librarians can read reports', r.status === 200 && Array.isArray(r.body.insights) && r.body.insights.length > 0, r.body.error);
  check('reports count QR check-ins and away check-outs', r.body.summary.qrCheckins === 1 && r.body.summary.deskCheckins === 2 && r.body.summary.awayCheckouts >= 1, JSON.stringify(r.body.summary));
  check('reports include the heat map and zones', Array.isArray(r.body.heatmap) && r.body.heatmap.length > 0 && r.body.zones.length > 0);
  r = await call('GET', '/admin/seats/qr?floor=1', admin);
  check('admins get printable QR codes per seat', r.status === 200 && r.body.seats.length > 0 && r.body.seats[0].svg.startsWith('<svg') && /\?seat=GF-/.test(r.body.seats[0].url));
  check('librarians cannot print QR codes', (await call('GET', '/admin/seats/qr', librarian)).status === 403);

  await tearDown();
});
