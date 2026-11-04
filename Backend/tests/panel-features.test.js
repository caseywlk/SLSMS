// Panel feedback: demand profiles, dynamic session limits, seat search, advance booking, seat feedback.
const { run, setUp } = require('./helpers');

run('Panel features: demand, dynamic limits, search, advance booking, feedback', async (check) => {
  const { db, library, call, addStudent, seatId, seatStatus, librarian, tearDown } = await setUp('slsms_test_panel');
  // Open all day so results do not depend on the time the test runs.
  const setHours = (open, close) => Promise.all([
    db.query("UPDATE system_settings SET setting_value = ? WHERE setting_key IN ('library_open', 'library_open_sunday')", [open]),
    db.query("UPDATE system_settings SET setting_value = ? WHERE setting_key = 'library_close'", [close]),
  ]);
  await setHours('00:00', '23:59');
  const [[clock]] = await db.query("SELECT DATE_FORMAT(CURDATE() + INTERVAL 1 DAY, '%Y-%m-%d') AS tomorrow, DATE_FORMAT(CURDATE() + INTERVAL 2 DAY, '%Y-%m-%d') AS later, DATE_FORMAT(CURDATE() - INTERVAL 1 DAY, '%Y-%m-%d') AS yesterday");
  const tomorrow = (time) => `${clock.tomorrow}T${time}`;
  const statusOf = async (bookingId) => (await db.query('SELECT status FROM bookings WHERE booking_id = ?', [bookingId]))[0][0].status;

  // ---------- Advance booking ----------
  const s1 = await addStudent('S1');
  const gf10 = await seatId('GF-010');
  let r = await call('POST', '/bookings', [s1, 'student'], { seatId: gf10, holdFrom: `${clock.later}T10:00` });
  check('the day after tomorrow is refused', r.status === 400, r.body.error);
  r = await call('POST', '/bookings', [s1, 'student'], { seatId: gf10, holdFrom: tomorrow('10:10') });
  check('a start time not on a 15-minute step is refused', r.status === 400, r.body.error);
  r = await call('POST', '/bookings', [s1, 'student'], { seatId: gf10, holdFrom: `${clock.yesterday}T10:00` });
  check('a past slot is refused', r.status === 400, r.body.error);
  await setHours('07:00', '23:59');
  r = await call('POST', '/bookings', [s1, 'student'], { seatId: gf10, holdFrom: tomorrow('06:00') });
  check('a slot before opening is refused', r.status === 400, r.body.error);
  await setHours('00:00', '23:59');
  r = await call('POST', '/bookings', [s1, 'student'], { seatId: gf10, holdFrom: tomorrow('10:00'), durationMinutes: 120 });
  const advanceId = r.body.booking?.id;
  check('booking GF-010 for tomorrow 10:00 works', r.status === 201 && r.body.booking.advance === true, r.body.error);
  check('the seat stays available today', (await seatStatus('GF-010')) === 'available');
  const s2 = await addStudent('S2');
  r = await call('POST', '/bookings', [s2, 'student'], { seatId: gf10, holdFrom: tomorrow('11:00') });
  check('an overlapping booking is refused', r.status === 409, r.body.error);
  r = await call('POST', '/bookings', [s2, 'student'], { seatId: gf10, holdFrom: tomorrow('12:30'), durationMinutes: 120 });
  check('a non-overlapping booking the same day works', r.status === 201, r.body.error);
  r = await call('POST', '/bookings', [s2, 'student'], { seatId: await seatId('GF-011') });
  check('one booking per student at a time', r.status === 409, r.body.error);

  const [s3, s4] = [await addStudent('S3'), await addStudent('S4')];
  await db.query("INSERT INTO bookings (session_start, session_end, status, created_at, hold_from, user_id, seat_id, session_limit_minutes) VALUES (TIMESTAMPADD(MINUTE, 60, NOW()), TIMESTAMPADD(MINUTE, 195, NOW()), 'upcoming', NOW(), TIMESTAMPADD(MINUTE, 60, NOW()), ?, ?, 120)", [s3, await seatId('GF-012')]);
  check('a seat booked from 60 min ahead stays available now', (await seatStatus('GF-012')) === 'available');
  r = await call('POST', '/bookings', [s4, 'student'], { seatId: await seatId('GF-012') });
  check('booking it now for 2 h is refused (overlap)', r.status === 409 && /booked from/.test(r.body.error), r.body.error);

  r = await call('POST', `/bookings/${advanceId}/checkin`, librarian);
  check("tomorrow's booking cannot be checked in today", r.status === 409, r.body.error);
  const moveBooking = (minutesAhead) => db.query('UPDATE bookings SET hold_from = TIMESTAMPADD(MINUTE, ?, NOW()), session_start = TIMESTAMPADD(MINUTE, ?, NOW()), session_end = TIMESTAMPADD(MINUTE, ?, NOW()) WHERE booking_id = ?', [minutesAhead, minutesAhead, minutesAhead + 135, advanceId]);
  await moveBooking(40);
  await library.maintainBookings();
  check('a booking 40 min ahead is not released early', (await statusOf(advanceId)) === 'upcoming');
  check('...and its seat is still available', (await seatStatus('GF-010')) === 'available');
  await moveBooking(10);
  await library.maintainBookings();
  check('once check-in opens (15 min before), the seat turns reserved', (await seatStatus('GF-010')) === 'booked');
  r = await call('POST', `/bookings/${advanceId}/checkin`, librarian);
  check('...and reception can check the student in', r.status === 200, r.body.error);

  // ---------- Demand profiles and dynamic limits ----------
  // 4 weeks of history at this hour: GF-101 every week (popular), GF-103 on 2 of 4 weeks, GF-102 never.
  const history = await addStudent('HIST');
  const addHistory = async (code, daysAgo) => db.query("INSERT INTO bookings (session_start, session_end, status, created_at, hold_from, user_id, seat_id) VALUES (TIMESTAMP(CURDATE() - INTERVAL ? DAY, MAKETIME(HOUR(NOW()), 0, 0)), TIMESTAMP(CURDATE() - INTERVAL ? DAY, MAKETIME(HOUR(NOW()), 0, 0)) + INTERVAL 59 MINUTE, 'completed', NOW(), NOW(), ?, ?)", [daysAgo, daysAgo, history, await seatId(code)]);
  for (const daysAgo of [7, 14, 21, 28]) await addHistory('GF-101', daysAgo);
  // Ranking: GF-107 and GF-109 are used every week at this hour, back to back (very popular); GF-110 on 2 of 4 weeks;
  // GF-112 is never booked but students keep being turned away from it.
  const addBackToBack = async (code, daysAgoList) => {
    for (const daysAgo of daysAgoList) {
      for (const offset of [0, 20, 40]) {
        await db.query("INSERT INTO bookings (session_start, session_end, status, created_at, hold_from, user_id, seat_id) VALUES (TIMESTAMP(CURDATE() - INTERVAL ? DAY, MAKETIME(HOUR(NOW()), ?, 0)), TIMESTAMP(CURDATE() - INTERVAL ? DAY, MAKETIME(HOUR(NOW()), ?, 0)) + INTERVAL 20 MINUTE, 'completed', NOW(), NOW(), ?, ?)", [daysAgo, offset, daysAgo, offset, history, await seatId(code)]);
      }
    }
  };
  await addBackToBack('GF-107', [7, 14, 21, 28]);
  await addBackToBack('GF-109', [7, 14, 21, 28]);
  await addBackToBack('GF-110', [7, 14]);
  for (let i = 0; i < 6; i += 1) await db.query("INSERT INTO seat_demand_signals (seat_id, signal_type, created_at) VALUES (?, 'refused', TIMESTAMP(CURDATE() - INTERVAL ? DAY, MAKETIME(HOUR(NOW()), 5, 0)))", [await seatId('GF-112'), 7 * (1 + (i % 4))]);
  for (const daysAgo of [7, 14]) await addHistory('GF-103', daysAgo);
  for (const daysAgo of [1, 2, 3]) await addHistory('GF-104', daysAgo);
  let refresh = await library.refreshDemandProfiles();
  check('refresh counts 7 days of history and switches on', refresh.historyDays === 7 && refresh.ready, JSON.stringify(refresh));
  const demandOf = async (code) => Number((await db.query('SELECT demand_score AS d FROM seat_demand_profile WHERE seat_id = ? AND day_of_week = DAYOFWEEK(NOW()) - 1 AND hour_of_day = HOUR(NOW())', [await seatId(code)]))[0][0].d);
  check('GF-101 (every week) scores 1.0', (await demandOf('GF-101')) === 1);
  check('GF-103 (2 of 4 weeks) scores 0.5', (await demandOf('GF-103')) === 0.5);
  check('GF-102 (never) scores 0', (await demandOf('GF-102')) === 0);

  const limitAtCheckin = async (code) => {
    const student = await addStudent(`L-${code}`);
    const booked = await call('POST', '/bookings', [student, 'student'], { seatId: await seatId(code) });
    const checkin = await call('POST', `/bookings/${booked.body.booking.id}/checkin`, librarian);
    const [[row]] = await db.query('SELECT TIMESTAMPDIFF(MINUTE, session_start, session_end) AS minutes FROM bookings WHERE booking_id = ?', [booked.body.booking.id]);
    return { minutes: Number(row.minutes), reason: checkin.body.sessionLimitReason };
  };
  const rankOf = async (code) => (await db.query('SELECT popularity_score AS s, popularity_rank AS r, session_limit_minutes AS m FROM seat_demand_profile WHERE seat_id = ? AND day_of_week = DAYOFWEEK(NOW()) - 1 AND hour_of_day = HOUR(NOW())', [await seatId(code)]))[0][0];
  const top = await rankOf('GF-109');
  check('a seat used every week and rebooked straight away ranks near the top', Number(top.r) > 0.95 && Number(top.s) >= 0.5, JSON.stringify(top));
  let limit = await limitAtCheckin('GF-102');
  check('never-wanted GF-102 gets the longest session (4 h)', limit.minutes === 240 && limit.reason === 'quiet', JSON.stringify(limit));
  limit = await limitAtCheckin('GF-109');
  check('most-wanted GF-109 gets about 1 h', limit.minutes <= 75 && limit.reason === 'popular', JSON.stringify(limit));
  limit = await limitAtCheckin('GF-110');
  check('moderately wanted GF-110 lands in between', limit.minutes > 75 && limit.minutes < 240, JSON.stringify(limit));
  const turned = await rankOf('GF-112');
  check("refused booking attempts raise a rarely booked seat's rank (under 4 h)", Number(turned.m) < 240 && Number(turned.m) > 150, JSON.stringify(turned));
  await db.query("UPDATE system_settings SET setting_value = '3' WHERE setting_key = 'demand_profile_days'");
  limit = await limitAtCheckin('GF-111');
  check('under 7 days of real history: every seat gets the longest session (4 h)', limit.minutes === 240 && limit.reason === 'default', JSON.stringify(limit));
  r = await call('GET', '/seats/demand', [await addStudent('SURVEY'), 'student']);
  check('under 7 days of real history: busy times come from the student survey', r.body.source === 'survey' && r.body.hours.some((hour) => hour.demand > 0), JSON.stringify(r.body).slice(0, 200));
  await db.query("UPDATE system_settings SET setting_value = '7' WHERE setting_key = 'demand_profile_days'");
  r = await call('POST', '/bookings', [await addStudent('REFUSED'), 'student'], { seatId: await seatId('GF-109') });
  const [[signal]] = await db.query("SELECT COUNT(*) AS n FROM seat_demand_signals WHERE seat_id = ? AND signal_type = 'refused' AND created_at >= NOW() - INTERVAL 1 MINUTE", [await seatId('GF-109')]);
  check('trying to book a taken seat is recorded as turned-away demand', r.status === 409 && Number(signal.n) === 1, `${r.status} ${signal.n}`);

  // ---------- Chosen study time ----------
  const d1 = await addStudent('D1');
  r = await call('POST', '/bookings', [d1, 'student'], { seatId: await seatId('GF-141'), holdFrom: tomorrow('09:15'), durationMinutes: 20 });
  check('a study time under 30 min is refused', r.status === 400, r.body.error);
  r = await call('POST', '/bookings', [d1, 'student'], { seatId: await seatId('GF-141'), holdFrom: tomorrow('09:15'), durationMinutes: 100 });
  check('a study time not in 15-minute steps is refused', r.status === 400, r.body.error);
  r = await call('POST', '/bookings', [d1, 'student'], { seatId: await seatId('GF-107'), durationMinutes: 150 });
  check('2 h 30 min on a most-wanted seat is refused, saying why', r.status === 409 && /top \d+% most wanted/.test(r.body.error), r.body.error);
  r = await call('POST', '/bookings', [d1, 'student'], { seatId: await seatId('GF-141'), holdFrom: tomorrow('09:15'), durationMinutes: 165 });
  check('2 h 45 min on a quiet seat at 09:15 tomorrow is accepted', r.status === 201 && r.body.booking.requestedMinutes === 165, r.body.error);
  await call('DELETE', `/bookings/${r.body.booking?.id}`, [d1, 'student']);
  // Closing at 00:00 means midnight, not the start of the day.
  await setHours('07:00', '00:00');
  const midnightA = await addStudent('MIDNIGHT-A');
  r = await call('POST', '/bookings', [midnightA, 'student'], { seatId: await seatId('GF-130'), holdFrom: `${clock.tomorrow}T23:00`, durationMinutes: 60 });
  check('closing at 00:00: a booking at 23:00 for 1 h is accepted', r.status === 201, r.body.error);
  r = await call('POST', '/bookings', [await addStudent('MIDNIGHT-B'), 'student'], { seatId: await seatId('GF-131'), holdFrom: `${clock.tomorrow}T23:00`, durationMinutes: 90 });
  check('closing at 00:00: a booking running past midnight is refused', r.status === 409 && /closes at 00:00/.test(r.body.error), r.body.error);
  await library.refreshDemandProfiles();
  const [[profileRows]] = await db.query('SELECT COUNT(*) AS n, MAX(hour_of_day) AS last FROM seat_demand_profile');
  check('closing at 00:00: popularity data covers the hours up to midnight', Number(profileRows.n) > 0 && Number(profileRows.last) === 23, JSON.stringify(profileRows));
  await call('DELETE', `/bookings/${(await db.query('SELECT booking_id FROM bookings WHERE user_id = ?', [midnightA]))[0][0].booking_id}`, [midnightA, 'student']);
  await setHours('00:00', '23:59');
  await library.refreshDemandProfiles();
  await setHours('00:00', '20:00');
  r = await call('POST', '/bookings', [d1, 'student'], { seatId: await seatId('GF-141'), holdFrom: tomorrow('19:00'), durationMinutes: 90 });
  check('a booking running past closing time is refused', r.status === 409 && /closes at 20:00/.test(r.body.error), r.body.error);
  await setHours('00:00', '23:59');
  const d2 = await addStudent('D2');
  r = await call('POST', '/bookings', [d2, 'student'], { seatId: await seatId('GF-142'), durationMinutes: 90 });
  const d2Id = r.body.booking.id;
  await call('POST', `/bookings/${d2Id}/checkin`, librarian);
  const [[d2Row]] = await db.query('SELECT TIMESTAMPDIFF(MINUTE, session_start, session_end) AS minutes FROM bookings WHERE booking_id = ?', [d2Id]);
  check('the session runs for the chosen 1 h 30 min', Number(d2Row.minutes) === 90, String(d2Row.minutes));
  // A short booking now fits before a later reservation that a full 2 h booking would overlap.
  const [d3, d4] = [await addStudent('D3'), await addStudent('D4')];
  await db.query("INSERT INTO bookings (session_start, session_end, status, created_at, hold_from, user_id, seat_id, requested_minutes) VALUES (TIMESTAMPADD(MINUTE, 75, NOW()), TIMESTAMPADD(MINUTE, 210, NOW()), 'upcoming', NOW(), TIMESTAMPADD(MINUTE, 75, NOW()), ?, ?, 120)", [d3, await seatId('GF-143')]);
  r = await call('POST', '/bookings', [d4, 'student'], { seatId: await seatId('GF-143') });
  check('a full-length booking now would overlap and is refused', r.status === 409, r.body.error);
  r = await call('POST', '/bookings', [d4, 'student'], { seatId: await seatId('GF-143'), durationMinutes: 45 });
  check('a 45 min booking now fits before it', r.status === 201, r.body.error);

  // ---------- Seat search ----------
  const searcher = await addStudent('SEARCH');
  r = await call('GET', '/seats?duration=180&floor=1', [searcher, 'student']);
  const codes = r.body.seats.map((seat) => seat.code);
  check('?duration=180 leaves out the most wanted seats', !codes.includes('GF-107') && !codes.includes('GF-109') && codes.includes('GF-106'));
  check('every result allows 180 minutes', r.body.seats.every((seat) => seat.maxSessionMinutes >= 180));
  r = await call('GET', '/seats?socket=true&floor=1', [searcher, 'student']);
  check('socket filter returns only seats with sockets', r.body.seats.length > 0 && r.body.seats.every((seat) => Number(seat.socket) === 1));
  r = await call('GET', `/seats?available=true&sort=recommended&limit=5&at=${tomorrow('10:00')}`, [searcher, 'student']);
  check('recommended search returns 5 seats free at that time', r.body.seats.length === 5 && r.body.seats.every((seat) => seat.availableForSlot));
  r = await call('GET', `/seats?available=true&at=${tomorrow('12:30')}&floor=1`, [searcher, 'student']);
  check('a seat booked for that time is not offered', !r.body.seats.some((seat) => seat.code === 'GF-010'));
  r = await call('GET', '/seats', [searcher, 'student']);
  check('the map lists all 618 seats exactly once', r.body.seats.length === 618 && new Set(r.body.seats.map((seat) => seat.id)).size === 618);
  r = await call('GET', '/seats/demand', [searcher, 'student']);
  check('GET /api/seats/demand returns the hourly curve', r.status === 200 && r.body.hours.length === 24 && r.body.ready === true);
  r = await call('GET', '/seats/demand', null);
  check('the demand endpoint requires sign-in', r.status === 401);

  // ---------- Feedback ----------
  const rater = await addStudent('RATER');
  r = await call('POST', '/bookings', [rater, 'student'], { seatId: await seatId('GF-120') });
  const ratedId = r.body.booking.id;
  check('cannot rate before the session ends', (await call('POST', `/bookings/${ratedId}/feedback`, [rater, 'student'], { rating: 5, tags: [], wouldReturn: true })).status === 400);
  await call('POST', `/bookings/${ratedId}/checkin`, librarian);
  await call('POST', `/bookings/${ratedId}/checkout`, librarian);
  check('checkout asks the student to rate the seat', (await db.query("SELECT 1 FROM notifications WHERE booking_id = ? AND type = 'reminder'", [ratedId]))[0].length === 1);
  check('a rating outside 1-5 is refused', (await call('POST', `/bookings/${ratedId}/feedback`, [rater, 'student'], { rating: 6, tags: [], wouldReturn: true })).status === 400);
  check('unknown tags are refused', (await call('POST', `/bookings/${ratedId}/feedback`, [rater, 'student'], { rating: 5, tags: ['Free coffee'], wouldReturn: true })).status === 400);
  check("cannot rate someone else's booking", (await call('POST', `/bookings/${ratedId}/feedback`, [searcher, 'student'], { rating: 5, tags: [], wouldReturn: true })).status === 404);
  check('a 5-star rating with tags is saved', (await call('POST', `/bookings/${ratedId}/feedback`, [rater, 'student'], { rating: 5, tags: ['Quiet area', 'Good lighting'], wouldReturn: true })).status === 201);
  check('a second rating for the same booking is refused', (await call('POST', `/bookings/${ratedId}/feedback`, [rater, 'student'], { rating: 4, tags: [], wouldReturn: false })).status === 409);
  check('feedback is written to the audit log', (await db.query("SELECT 1 FROM audit_logs WHERE action = 'FEEDBACK_SUBMITTED' AND target_id = ?", [ratedId]))[0].length === 1);
  check('/my marks the booking as rated', (await call('GET', '/bookings/my', [rater, 'student'])).body.bookings[0].hasFeedback === true);
  refresh = await library.refreshDemandProfiles();
  const [[sentiment]] = await db.query('SELECT MAX(sentiment_score) AS s FROM seat_demand_profile WHERE seat_id = ?', [await seatId('GF-120')]);
  check('5 stars + would return -> sentiment 1.0', Number(sentiment.s) === 1);
  const rated = (await call('GET', '/seats?floor=1', [searcher, 'student'])).body.seats.find((seat) => seat.code === 'GF-120');
  check('the seat list shows the rating', rated.avgRating === 5 && rated.ratingCount === 1 && rated.returnRate === 1);

  // ---------- Extensions respect a later advance booking ----------
  const ext = await addStudent('EXT');
  r = await call('POST', '/bookings', [ext, 'student'], { seatId: await seatId('GF-130') });
  const extId = r.body.booking.id;
  await call('POST', `/bookings/${extId}/checkin`, librarian);
  await db.query('UPDATE bookings SET session_end = TIMESTAMPADD(MINUTE, 8, NOW()) WHERE booking_id = ?', [extId]);
  await db.query("INSERT INTO bookings (session_start, session_end, status, created_at, hold_from, user_id, seat_id, session_limit_minutes) VALUES (TIMESTAMPADD(MINUTE, 48, NOW()), TIMESTAMPADD(MINUTE, 183, NOW()), 'upcoming', NOW(), TIMESTAMPADD(MINUTE, 48, NOW()), ?, ?, 120)", [await addStudent('LATER'), await seatId('GF-130')]);
  r = await call('POST', `/bookings/${extId}/extend`, [ext, 'student'], { minutes: 60 });
  check('extending into a later booking is refused, with the free minutes', r.status === 409 && /up to 40 minutes/.test(r.body.error), r.body.error);
  check('extending within the free time works', (await call('POST', `/bookings/${extId}/extend`, [ext, 'student'], { minutes: 30 })).status === 200);

  // ---------- Opening hours ----------
  const [[now]] = await db.query('SELECT HOUR(NOW()) AS h');
  const hourText = (hour) => `${String(hour % 24).padStart(2, '0')}:00`;
  await setHours(hourText(now.h + 2), hourText(now.h + 3));
  r = await call('POST', '/bookings', [await addStudent('NIGHT'), 'student'], { seatId: await seatId('GF-140') });
  check('booking "now" while the library is closed is refused', r.status === 409 && /closed now/.test(r.body.error), r.body.error);
  await setHours(hourText(now.h), hourText(now.h + 2));
  r = await call('POST', '/bookings', [await addStudent('LATE'), 'student'], { seatId: await seatId('GF-141') });
  check('without a chosen length, the session is cut to closing time', r.status === 201 && r.body.booking.requestedMinutes <= 120, r.body.error || r.body.booking.requestedMinutes);
  await setHours('00:00', '23:59');

  // ---------- Sockets confirmed by students ----------
  const socketSeat = await seatId('FF-300');
  const rateWithSocket = async (name) => {
    const student = await addStudent(name);
    const [booking] = await db.query("INSERT INTO bookings (session_start, session_end, status, created_at, user_id, seat_id) VALUES (NOW() - INTERVAL 3 HOUR, NOW() - INTERVAL 2 HOUR, 'completed', NOW(), ?, ?)", [student, socketSeat]);
    await db.query("INSERT INTO seat_feedback (booking_id, seat_id, user_id, rating, tags, would_return) VALUES (?, ?, ?, 4, 'Quiet area,Has socket', 1)", [booking.insertId, socketSeat, student]);
  };
  const socketSeats = async () => (await call('GET', '/seats?socket=true', [s1, 'student'])).body.seats.map((seat) => seat.code);
  check('a study seat has no socket until students say so', !(await socketSeats()).includes('FF-300'));
  await rateWithSocket('SOCK1');
  check('one student saying "Has socket" is not enough', !(await socketSeats()).includes('FF-300'));
  await rateWithSocket('SOCK2');
  const confirmed = (await call('GET', '/seats', [s1, 'student'])).body.seats.find((seat) => seat.code === 'FF-300');
  check('two students confirm it: the seat has a socket', (await socketSeats()).includes('FF-300') && confirmed.socket === 1 && confirmed.socketVotes === 2, JSON.stringify({ socket: confirmed.socket, votes: confirmed.socketVotes }));
  check('computer stations always have sockets', (await socketSeats()).length > 1);

  // ---------- Sundays open later ----------
  const sundayRules = { ...library.bookingRules(await library.settings()), libraryOpen: '07:00', libraryOpenSunday: '13:00', libraryClose: '00:00' };
  check('Sunday 10:00: the library is still closed', library.minutesUntilClose(sundayRules, '2026-11-08 10:00:00') === 0);
  check('Sunday 13:00: open until midnight', library.minutesUntilClose(sundayRules, '2026-11-08 13:00:00') === 660);
  check('Monday 10:00: open as usual', library.minutesUntilClose(sundayRules, '2026-11-09 10:00:00') === 840);
  check('Saturday 23:30: half an hour left', library.minutesUntilClose(sundayRules, '2026-11-07 23:30:00') === 30);
  const lateRules = { ...sundayRules, libraryClose: '01:00' };
  check('closing at 01:00: Sunday 00:30 still belongs to Saturday', library.minutesUntilClose(lateRules, '2026-11-08 00:30:00') === 30);
  check('closing at 01:00: Monday 00:30 belongs to Sunday', library.minutesUntilClose(lateRules, '2026-11-09 00:30:00') === 30);

  // ---------- Settings are checked before saving ----------
  const [[adminRow]] = await db.query("SELECT user_id FROM users WHERE role = 'Admin' LIMIT 1");
  const admin = [adminRow.user_id, 'admin'];
  check('a badly typed closing time is refused', (await call('PUT', '/admin/settings', admin, { settings: { library_close: '25:00' } })).status === 400);
  check('an unknown setting is refused', (await call('PUT', '/admin/settings', admin, { settings: { made_up: '1' } })).status === 400);
  check('a shortest session longer than the longest is refused', (await call('PUT', '/admin/settings', admin, { settings: { session_min_minutes: 300, session_max_minutes: 240 } })).status === 400);
  r = await call('PUT', '/admin/settings', admin, { settings: { arrival_window_minutes: '20' } });
  check('a valid setting is saved', r.status === 200 && r.body.settings.arrival_window_minutes === '20', r.body.error);

  // ---------- Profile and sign-in ----------
  r = await call('PUT', '/auth/profile', [s1, 'student'], { fullName: 'Student One', email: 'someone@gmail.com' });
  check('the profile cannot switch to a non-MUBAS email', r.status === 400 && /MUBAS/.test(r.body.error), r.body.error);
  for (let attempt = 0; attempt < 10; attempt += 1) await call('POST', '/auth/login', null, { identifier: 'nobody@mubas.ac.mw', password: 'wrong-password' });
  r = await call('POST', '/auth/login', null, { identifier: 'nobody@mubas.ac.mw', password: 'wrong-password' });
  check('after 10 wrong passwords, sign-in waits 15 minutes', r.status === 429, r.body.error);

  await tearDown();
});
