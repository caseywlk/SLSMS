// Reserve next, adding time, moving seats, and how the seat passes between students.
const { run, setUp } = require('./helpers');

run('Booking flow: reserve next, extensions, seat moves', async (check) => {
  const { db, library, call, addStudent, seatId, seatStatus, librarian, tearDown } = await setUp('slsms_test_booking_flow');
  const setEnd = (bookingId, minutesFromNow) => db.query('UPDATE bookings SET session_end = TIMESTAMPADD(MINUTE, ?, NOW()) WHERE booking_id = ?', [minutesFromNow, bookingId]);
  const statusOf = async (bookingId) => (await db.query('SELECT status FROM bookings WHERE booking_id = ?', [bookingId]))[0][0].status;
  const [a, b, c, d] = [await addStudent('A'), await addStudent('B'), await addStudent('C'), await addStudent('D')];
  const gf1 = await seatId('GF-001');

  let r = await call('POST', '/bookings', [a, 'student'], { seatId: gf1 });
  const idA = r.body.booking.id;
  check('A reserves GF-001', r.status === 201);
  check('reception checks A in', (await call('POST', `/bookings/${idA}/checkin`, librarian)).status === 200);

  await setEnd(idA, 60);
  r = await call('POST', '/bookings', [b, 'student'], { seatId: gf1 });
  check('B cannot reserve an occupied seat with 60 min left', r.status === 409, r.body.error);
  r = await call('POST', `/bookings/${idA}/extend`, [a, 'student'], { minutes: 30 });
  check('A cannot extend with 60 min left', r.status === 409, r.body.error);

  await setEnd(idA, 12);
  r = await call('POST', '/bookings', [b, 'student'], { seatId: gf1 });
  const idB = r.body.booking?.id;
  check('B reserves GF-001 next with 12 min left', r.status === 201 && r.body.booking.reservedNext === true, r.body.error);
  const [[hold]] = await db.query('SELECT hold_from, (SELECT session_end FROM bookings WHERE booking_id = ?) AS a_end FROM bookings WHERE booking_id = ?', [idA, idB]);
  check("B's arrival window starts when A's session ends", hold.hold_from === hold.a_end);
  check('the seat still shows A in session', ['occupied', 'almostfree'].includes(await seatStatus('GF-001')));
  r = await call('POST', '/bookings', [c, 'student'], { seatId: gf1 });
  check('C cannot also queue for GF-001', r.status === 409, r.body.error);

  await setEnd(idA, 8);
  r = await call('POST', `/bookings/${idA}/extend`, [a, 'student'], { minutes: 30 });
  check('A cannot extend when B reserved next', r.status === 409, r.body.error);
  r = await call('POST', `/bookings/${idB}/checkin`, librarian);
  check('B cannot be checked in while A is still seated', r.status === 409, r.body.error);

  check('B cancels the queued reservation', (await call('DELETE', `/bookings/${idB}`, [b, 'student'])).status === 200);
  check('the seat stays with A', ['occupied', 'almostfree'].includes(await seatStatus('GF-001')));
  r = await call('POST', `/bookings/${idA}/extend`, [b, 'student'], { minutes: 30 });
  check("B cannot extend A's session", r.status === 404, r.body.error);
  r = await call('POST', `/bookings/${idA}/extend`, [a, 'student'], { minutes: 90 });
  check('A extends by 90 min in the last 10 min', r.status === 200 && Number(r.body.extendedMinutes) === 90, r.body.error);
  await setEnd(idA, 5);
  // Extra time is capped by the seat's limit (4 h here: no week of real bookings yet, so every seat gets the longest session).
  r = await call('POST', `/bookings/${idA}/extend`, [a, 'student'], { minutes: 180 });
  check('A cannot go past the seat limit in extra time (150 min left)', r.status === 400 && /up to 150/.test(r.body.error), r.body.error);
  r = await call('POST', `/bookings/${idA}/extend`, librarian, { minutes: 150 });
  check('reception adds the last 150 min', r.status === 200 && Number(r.body.extendedMinutes) === 240, r.body.error);

  await setEnd(idA, 10);
  r = await call('POST', '/bookings', [d, 'student'], { seatId: gf1 });
  const idD = r.body.booking?.id;
  check('D reserves next', r.status === 201, r.body.error);
  await db.query('UPDATE bookings SET session_end = TIMESTAMPADD(SECOND, -5, NOW()) WHERE booking_id = ?', [idA]);
  await library.maintainBookings();
  check("A's session completes automatically", (await statusOf(idA)) === 'completed');
  check('the seat passes to D', (await seatStatus('GF-001')) === 'booked');
  const [notes] = await db.query("SELECT 1 FROM notifications WHERE user_id = ? AND message LIKE '%free now%'", [d]);
  check('D is told the seat is free', notes.length === 1);
  check('A is asked to rate the seat', (await db.query("SELECT 1 FROM notifications WHERE booking_id = ? AND type = 'reminder'", [idA]))[0].length === 1);
  check('reception checks D in', (await call('POST', `/bookings/${idD}/checkin`, librarian)).status === 200);

  // Moving seats: E's seat is reserved by F, so E may book another seat in the last 10 minutes.
  const [e, f, g] = [await addStudent('E'), await addStudent('F'), await addStudent('G')];
  r = await call('POST', '/bookings', [e, 'student'], { seatId: await seatId('GF-030') });
  const idE = r.body.booking.id;
  await call('POST', `/bookings/${idE}/checkin`, librarian);
  await setEnd(idE, 12);
  r = await call('POST', '/bookings', [f, 'student'], { seatId: await seatId('GF-030') });
  const idF = r.body.booking?.id;
  check('F reserves GF-030 next', r.status === 201, r.body.error);
  r = await call('POST', '/bookings', [e, 'student'], { seatId: await seatId('GF-031') });
  check('E cannot move yet with 12 min left', r.status === 409, r.body.error);
  await setEnd(idE, 8);
  r = await call('POST', '/bookings', [e, 'student'], { seatId: await seatId('GF-031') });
  const idE2 = r.body.booking?.id;
  check('E books GF-031 in the last 10 min', r.status === 201 && r.body.booking.moving === true, r.body.error);
  check('E cannot book a third seat', (await call('POST', '/bookings', [e, 'student'], { seatId: await seatId('GF-032') })).status === 409);
  check('reception checks E in at GF-031 early', (await call('POST', `/bookings/${idE2}/checkin`, librarian)).status === 200);
  check("E's old session ended", (await statusOf(idE)) === 'completed');
  check('GF-030 passes to F', (await seatStatus('GF-030')) === 'booked');
  check('reception checks F in', (await call('POST', `/bookings/${idF}/checkin`, librarian)).status === 200);

  r = await call('POST', '/bookings', [g, 'student'], { seatId: await seatId('GF-040') });
  await call('POST', `/bookings/${r.body.booking.id}/checkin`, librarian);
  await setEnd(r.body.booking.id, 8);
  r = await call('POST', '/bookings', [g, 'student'], { seatId: await seatId('GF-041') });
  check('G cannot hold two seats when nobody reserved theirs', r.status === 409, r.body.error);

  await tearDown();
});
