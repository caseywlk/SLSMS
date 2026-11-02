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
  r = await call('PUT', `/admin/users/${a}`, admin, { fullName: 'Alice Banda', email: 'Alice@Test.mw', studentId: 'BED-1', role: 'Student' });
  check('admin edits name, email and registration number', r.status === 200 && (await userRow(a)).full_name === 'Alice Banda' && (await userRow(a)).email === 'alice@test.mw', r.body.error);
  r = await call('PUT', `/admin/users/${b}`, admin, { fullName: 'B', email: 'alice@test.mw' });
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

  await tearDown();
});
