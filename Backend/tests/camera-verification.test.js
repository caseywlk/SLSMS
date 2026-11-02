// Cameras only confirm; they never change seats. Every camera/booking combination is checked.
const { run, setUp } = require('./helpers');

run('Camera seat verification', async (check) => {
  const { db, call, addStudent, seatId, seatStatus, librarian, tearDown } = await setUp('slsms_test_camera');
  const book = async (code, status, startedMinutesAgo = 30) => {
    const user = await addStudent(code);
    await db.query('INSERT INTO bookings (session_start, session_end, status, created_at, hold_from, user_id, seat_id) VALUES (TIMESTAMPADD(MINUTE, ?, NOW()), TIMESTAMPADD(MINUTE, 60, NOW()), ?, NOW(), NOW(), ?, ?)', [-startedMinutesAgo, status, user, await seatId(code)]);
    await db.query('UPDATE seats SET status = ? WHERE seat_code = ?', [status === 'active' ? 'occupied' : 'booked', code]);
  };
  const report = (observations) => call('POST', '/camera/observations', librarian, { cameraName: 'Test phone', observations });
  const ageState = (code, minutes) => db.query('UPDATE camera_seat_state c JOIN seats s ON s.seat_id = c.seat_id SET c.state_since = TIMESTAMPADD(MINUTE, ?, NOW()) WHERE s.seat_code = ?', [-minutes, code]);

  await book('GF-001', 'active');
  await book('GF-002', 'active');
  await book('GF-003', 'active');
  await book('GF-004', 'active', 2);
  await book('GF-007', 'upcoming');
  await db.query("UPDATE seats SET status = 'out_of_service' WHERE seat_code = 'GF-009'");

  const response = await report([
    { seatCode: 'GF-001', isOccupied: true }, { seatCode: 'GF-002', isOccupied: false }, { seatCode: 'GF-003', isOccupied: false },
    { seatCode: 'GF-004', isOccupied: false }, { seatCode: 'GF-005', isOccupied: true }, { seatCode: 'GF-006', isOccupied: false },
    { seatCode: 'GF-007', isOccupied: true }, { seatCode: 'GF-008', isOccupied: false }, { seatCode: 'GF-009', isOccupied: true },
  ]);
  check('camera report accepted', response.status === 202);
  check('camera does not change seat status', (await seatStatus('GF-005')) === 'available');
  const student = await addStudent('NOT-STAFF');
  check('students cannot post camera reports', (await call('POST', '/camera/observations', [student, 'student'], { cameraName: 'x', observations: [{ seatCode: 'GF-001', isOccupied: true }] })).status === 401);

  await ageState('GF-002', 3);
  await ageState('GF-003', 22);
  await ageState('GF-004', 60);
  await db.query("UPDATE camera_seat_state c JOIN seats s ON s.seat_id = c.seat_id SET c.last_seen = TIMESTAMPADD(MINUTE, -5, NOW()) WHERE s.seat_code = 'GF-008'");

  let result = (await call('GET', '/admin/verification', librarian)).body;
  const bySeat = Object.fromEntries(result.seats.map((seat) => [seat.seatCode, seat]));
  const expect = (code, resultName, checkName, label) => check(label, bySeat[code]?.result === resultName && bySeat[code]?.check === checkName, `${bySeat[code]?.result}/${bySeat[code]?.check}`);
  expect('GF-001', 'confirmed', 'checked_in_present', 'checked in + person = confirmed');
  expect('GF-002', 'away', 'checked_in_away', 'checked in + empty 3 min = briefly away');
  expect('GF-003', 'alert', 'checked_in_absent', 'checked in + empty 22 min (over the 20 min allowance for a seat nobody else wants) = flagged');
  expect('GF-004', 'away', 'checked_in_away', 'absence counts from check-in time');
  expect('GF-005', 'alert', 'unbooked_occupied', 'no booking + person = flagged');
  expect('GF-006', 'confirmed', 'available_empty', 'available + empty = confirmed');
  expect('GF-007', 'alert', 'reserved_occupied', 'reserved, not checked in + person = flagged');
  expect('GF-008', 'offline', 'camera_offline', 'no report for 5 min = camera offline');
  expect('GF-009', 'alert', 'out_of_service_occupied', 'out of service + person = flagged');
  check('flagged seats name the booked student', bySeat['GF-003']?.studentName === 'Student GF-003');

  await report([{ seatCode: 'GF-003', isOccupied: true }]);
  result = (await call('GET', '/admin/verification', librarian)).body;
  check('student returns -> confirmed', result.seats.find((seat) => seat.seatCode === 'GF-003').check === 'checked_in_present');

  await tearDown();
});
