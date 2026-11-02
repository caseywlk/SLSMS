// Account management by administrators: edit, deactivate, reset password, delete.
const { run, setUp } = require('./helpers');

run('User management: edit, deactivate, reset password, delete', async (check) => {
  const { db, call, addStudent, seatId, seatStatus, librarian, tearDown } = await setUp('slsms_test_users');
  const [[adminRow]] = await db.query("SELECT user_id FROM users WHERE role = 'Admin' LIMIT 1");
  const admin = [adminRow.user_id, 'admin'];
  const userRow = async (id) => (await db.query('SELECT * FROM users WHERE user_id = ?', [id]))[0][0];

  const a = await addStudent('UA');
  const b = await addStudent('UB');
  let r = await call('PUT', `/admin/users/${a}`, librarian, { fullName: 'X', email: 'x@test.mw' });
  check('librarians cannot edit accounts', r.status === 403);
  r = await call('PUT', `/admin/users/${a}`, admin, { fullName: 'Alice Banda', email: 'Bed24-ABanda@MUBAS.ac.mw', studentId: 'bed-24-ed-101', role: 'Student' });
  check('admin edits name, email and registration number', r.status === 200 && (await userRow(a)).full_name === 'Alice Banda' && (await userRow(a)).email === 'bed24-abanda@mubas.ac.mw' && (await userRow(a)).student_id === 'BED/24/ED/101', r.body.error);
  r = await call('PUT', `/admin/users/${a}`, admin, { fullName: 'Alice Banda', email: 'alice@gmail.com', studentId: 'BED/24/ED/101', role: 'Student' });
  check('a non-MUBAS email is refused', r.status === 400 && /MUBAS/.test(r.body.error), r.body.error);
  r = await call('PUT', `/admin/users/${a}`, admin, { fullName: 'Alice Banda', email: 'bed24-abanda@mubas.ac.mw', studentId: 'BED-1', role: 'Student' });
  check('a badly formed registration number is refused', r.status === 400, r.body.error);
  r = await call('PUT', `/admin/users/${b}`, admin, { fullName: 'B', email: 'bed24-abanda@mubas.ac.mw', studentId: 'BED/24/ED/102', role: 'Student' });
  check('an email already in use is refused', r.status === 409, r.body.error);
  r = await call('PUT', `/admin/users/${admin[0]}`, admin, { fullName: 'Admin', email: 'admin@mubas.ac.mw', role: 'Staff' });
  check('an admin cannot remove their own admin role', r.status === 400, r.body.error);

  r = await call('POST', '/bookings', [a, 'student'], { seatId: await seatId('GF-001') });
  check('student books a seat', r.status === 201, r.body.error);
  r = await call('PATCH', `/admin/users/${a}/status`, admin, { isActive: false });
  check('admin deactivates the student; their booking is cancelled', r.status === 200 && /1 booking cancelled/.test(r.body.message), r.body.message || r.body.error);
  check('the seat is free again', (await seatStatus('GF-001')) === 'available');
  r = await call('GET', '/bookings/my', [a, 'student']);
  check('a deactivated account is signed out on its next request', r.status === 401, r.body.error);
  r = await call('PATCH', `/admin/users/${admin[0]}/status`, admin, { isActive: false });
  check('an admin cannot deactivate themselves', r.status === 400);
  r = await call('PATCH', `/admin/users/${a}/status`, admin, { isActive: true });
  check('admin reactivates the student', r.status === 200 && Number((await userRow(a)).is_active) === 1);

  r = await call('POST', `/admin/users/${a}/password`, admin, { password: 'short' });
  check('a short password is refused', r.status === 400);
  const before = (await userRow(a)).password_hash;
  r = await call('POST', `/admin/users/${a}/password`, admin, { password: 'NewPass123' });
  check('admin sets a new password', r.status === 200 && (await userRow(a)).password_hash !== before);

  r = await call('DELETE', `/admin/users/${a}`, admin);
  const gone = await userRow(a);
  check('deleting a student with history anonymises them', r.status === 200 && gone.full_name === 'Deleted user' && gone.student_id === null && Number(gone.is_active) === 0, r.body.error);
  check('their booking history is kept', (await db.query('SELECT COUNT(*) AS n FROM bookings WHERE user_id = ?', [a]))[0][0].n > 0);
  r = await call('DELETE', `/admin/users/${b}`, admin);
  check('deleting an account with no history removes it completely', r.status === 200 && !(await userRow(b)));
  r = await call('DELETE', `/admin/users/${admin[0]}`, admin);
  check('an admin cannot delete themselves', r.status === 400);

  // Registration: MUBAS students only.
  const register = (body) => call('POST', '/auth/register', null, { fullName: 'Chikondi Banda', password: 'StrongPass1', ...body });
  r = await register({ email: 'chikondi@gmail.com', studentId: 'BIS/23/ME/050' });
  check('registration refuses a non-MUBAS email', r.status === 400 && /MUBAS email/.test(r.body.error), r.body.error);
  r = await register({ email: 'bis23-cbanda@mubas.ac.mw', studentId: '12345' });
  check('registration refuses a badly formed registration number', r.status === 400 && /BIS\/23\/ME\/019/.test(r.body.error), r.body.error);
  r = await register({ email: 'bis23-cbanda@mubas.ac.mw', studentId: 'BIS/45/ME/050' });
  check('registration refuses a future intake year', r.status === 400 && /intake year/.test(r.body.error), r.body.error);
  r = await register({ email: 'bit22-cbanda@mubas.ac.mw', studentId: 'BIS/23/ME/050' });
  check('registration refuses an email and registration number that do not match', r.status === 400 && /Check both/.test(r.body.error), r.body.error);
  r = await register({ fullName: 'Chikondi', email: 'bis23-cbanda@mubas.ac.mw', studentId: 'BIS/23/ME/050' });
  check('registration needs a first name and surname', r.status === 400, r.body.error);
  r = await register({ email: 'BIS23-CBanda@mubas.ac.mw', studentId: 'bis-23-me-050' });
  check('a MUBAS student registers; details are stored in standard form', r.status === 201 && r.body.user.studentId === 'BIS/23/ME/050' && r.body.user.email === 'bis23-cbanda@mubas.ac.mw', r.body.error);
  r = await register({ email: 'bis23-other@mubas.ac.mw', studentId: 'BIS/23/ME/050' });
  check('the same registration number cannot register twice', r.status === 409 && /registration number/.test(r.body.error), r.body.error);
  r = await call('POST', '/auth/login', null, { identifier: 'bis-23-me-050', password: 'StrongPass1' });
  check('signing in with the registration number typed with dashes works', r.status === 200 && Boolean(r.body.token), r.body.error);

  await tearDown();
});
