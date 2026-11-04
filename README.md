# MUBAS Smart Library Seat Management System

A web application (phone and desktop browsers) with a Student Portal, Librarian Dashboard and Super Admin Panel. The Node.js/Express API stores everything in a MySQL database (`mubas_seats`).

The interactive floor-plan view contains 618 individually selectable positions. It models the supplied partition geometry: the visual divider lines are physical partitions, while the selectable coloured blocks are the actual cubicles and computer stations.

- Ground Floor: 146 positions, including 14 computer stations (`GF-001`–`GF-146`)
- First Floor: 472 study cubicles (`FF-001`–`FF-472`)

## Booking and reception workflow

- **Who can register:** only MUBAS students. The email must end in `@mubas.ac.mw`, and the registration number must look like `BIS/23/ME/019` (dashes, spaces or lower case are accepted and stored in that standard form; the intake year must be within the last 10 years). If the email starts with a programme and year (`bis23-…`), it must match the registration number. Students can sign in with their email or registration number.

- A student books a position **now**, **later today**, or **tomorrow** (15-minute slots during library hours). Bookings are refused while the library is closed (on Sundays it opens later: 13:00 by default, Settings → *Opens on Sunday*), and no session (or extra time) runs past closing time. A booking for later leaves the seat open for others until 15 minutes before its time; two bookings on the same seat can never overlap.
- Each booking has a 15-minute arrival window (from its start time). The study session starts only after the student checks in (QR code at the seat, or at reception); check-in opens 15 minutes early. A late check-in during the extra 10-minute warning period is allowed, but the late time is deducted from the session.
- Students check in and out either at reception (a librarian or administrator searches by registration number, name, or email, and can also book on a student's behalf) or by **scanning the QR code on the seat**. A self check-in (QR scan or typed seat code) only works while the seat camera sees someone at the seat; if the seat has no working camera, the student checks in at reception. Scanning again says "I'm back" (resets the away timer) or checks out. Scanning a seat someone else holds says it is booked by another student (or a lecturer) and until when. Administrators print the codes from **Seat QR codes**. Students with a booking scan from **Scan seat QR** in the app (live camera, or typing the seat code if their phone camera does not work), or with their phone's camera app, which opens the same page.
- After 15 minutes without check-in the student gets a final warning; after another 5 minutes the booking is released automatically (both times are settings).
- In the last 15 minutes of a session the seat is **Almost free**: another student can reserve it next. If nobody does, the student can add time in the last 10 minutes, up to the seat's popularity-ranked limit in total (no fixed maximum). If somebody does, the student may book another seat in the last 10 minutes and move.
- Students can enable an optional Pomodoro focus timer in **My profile**.

## Demand-aware booking (panel feedback)

- **Demand profiles.** Once a day (02:15, and at start-up) `refreshDemandProfiles()` rebuilds `seat_demand_profile` with plain SQL: for every seat, weekday, and opening hour, `demand_score` is the share of the last 4 weeks in which the seat was in use at that hour (completed bookings, using the real check-out time). `sentiment_score` combines seat ratings (70%) and "would return" answers (30%) from the last 90 days.
- **Popularity-ranked session limits (no fixed lengths).** Every day each seat gets a popularity score for every weekday and hour: how often it is occupied (40%), how quickly it is rebooked after someone leaves (25%), turned-away demand — refused booking attempts and "Find me a seat" picks (20%) — and how much students like it (15%). Seats are ranked within each hour and placed on a sliding scale: the most wanted get the shortest sessions (1 h), the least wanted the longest (4 h) (Settings → *Shortest/Longest session*). The rank only takes full effect for seats in genuinely high demand (score ≥ 0.7), so a rarely used seat is never cut short just for ranking first. Students choose their own length up to that limit; extra time at the end is limited the same way. Until there are 7 days of real bookings, every seat gets the longest session (see below).
- **When is the library busy?** The student dashboard shows typical seat use by hour for today or tomorrow, and the quietest upcoming hours.
- **Find me a seat.** On the floor plans, students say how long they need, when, which floor, and whether they need a socket; the system returns free seats that allow that session length, ranked by rating (unrated counts as 3★) and then by how few people want them, each with a short reason ("Popular and well-rated", "Quiet — available for long sessions").
- **Seat feedback.** After a session ends the student is asked: 1–5 stars, what they liked (Good lighting, Quiet area, Near resources, Comfortable, Has socket, Good view), and whether they would return. One rating per booking.

### API additions

| Endpoint | Purpose |
| --- | --- |
| `GET /api/seats?duration=180&at=2026-10-20T10:00&floor=1&socket=true&available=true&sort=recommended&limit=8` | Seat search. Every seat also carries `demandScore`, `sentimentScore`, `maxSessionMinutes`, `avgRating`, `ratingCount`, `returnRate`, `nextHoldAt`. |
| `GET /api/seats/demand?day=0-6&hour=H` | Typical demand by hour for a weekday (0 = Sunday); with `hour`, per-seat scores. |
| `POST /api/bookings` / `POST /api/admin/bookings` with `holdFrom: "YYYY-MM-DDTHH:MM"` | Book ahead (today or tomorrow, :00/:30, library hours). Omit for now. |
| `POST /api/bookings/:id/feedback` `{ rating, tags, wouldReturn }` | Rate a completed session (students, own bookings). |
| `GET/POST /api/bookings/scan/:seatCode` `{ action: 'checkin' \| 'back' \| 'checkout' }` | Seat QR code: what the student can do at that seat, and doing it. |
| `POST /api/admin/bookings/:id/restore` | Undo an automatic "away" check-out within 30 minutes. |
| `GET /api/admin/seats/qr?floor=1` | Printable QR codes (SVG) for every seat (administrators). |
| `GET /api/admin/reports?days=30` | Report figures and written suggestions (librarians and administrators). |
| `GET /api/messages`, `GET/POST /api/messages/threads/:id`, `POST /api/messages` `{ to, body }`, `GET /api/messages/people?query=` | Messages inbox. `to` is `reception` (students), `admins` (librarians) or a user id (staff). |
| `PUT /api/admin/users/:id`, `PATCH /api/admin/users/:id/status` `{ isActive }`, `POST /api/admin/users/:id/password`, `DELETE /api/admin/users/:id` | Admin account management. Deactivating cancels the user's bookings and signs them out on their next request; deleting anonymises accounts that have history and removes those that do not. Admins cannot deactivate, delete, or demote themselves. |

All new endpoints require a signed-in user (JWT) with the right role, use parameterised queries, and write to the audit log.

## Camera seat verification

Cameras confirm who is seated. Open **Cameras → Camera station** on a computer (or phone) and press **Find cameras**: every connected camera (USB webcams, built-in cameras) is listed, and several can run at once, each with its own name and seat zones. Draw a box over each seat a camera can see; people are detected in the browser with TensorFlow.js (COCO-SSD) and only seat codes with occupied/free results are sent — never images. Running cameras keep detecting on every page and resume after a reload. Network CCTV cameras need a small bridge program that posts to the API below.

The **Cameras** page compares each covered seat with its booking:

- Confirmed: a checked-in student is at their seat, or a free seat is empty.
- Needs checking: someone is sitting at a seat with no booking, at a reserved seat that is not checked in yet, or at an out-of-service seat; or a checked-in student has been away longer than the limit in **Settings → Camera checks** (10 minutes by default).
- Camera offline: no report from that camera for 3 minutes.

Seat status always comes from bookings, never from the camera. The one automatic action is the **away allowance**: when a camera sees nobody at a checked-in seat, the student is warned at half the allowance and the session ends (seat freed, student and reception notified) when it runs out. The allowance depends on how many other people want the seat — nobody: 20 min, 1–2 people: 15 min, 3 or more: 10 min (all settings). Reception can **restore** an automatically ended session from the dashboard for 30 minutes. Observations are stored in `camera_observations` and `camera_seat_state`. `POST /api/camera/observations` accepts either a signed-in staff member (the camera station) or the `x-camera-key` header matching `CAMERA_INGEST_KEY` (for a CCTV bridge):

```json
{
  "cameraName": "Ground-floor-west",
  "observations": [
    { "seatCode": "GF-001", "isOccupied": true, "confidence": 0.94 },
    { "seatCode": "GF-002", "isOccupied": false, "confidence": 0.91 }
  ]
}
```

## Messages

Each student has one conversation with **Reception**: any librarian or administrator can read and answer it. Librarians can write to a student directly (also from the reception desk card), and each librarian has a conversation with the **administrators**. Unread messages show as a badge on **Messages**; an open conversation checks for replies every 15 seconds.

## Reports and suggestions

**Reports** (librarians and administrators) cover the last 7, 30 or 90 days: bookings per day with no-shows, a day × hour heat map of check-ins, most and least loved seats, what students value (feedback tags), area popularity (sessions per seat), check-ins by hour, QR versus desk check-ins, and camera figures. The **Suggestions** panel is written by simple, explainable rules in `Backend/services/reports.js` (busiest and quietest times, high no-show rate, poorly rated or never-used seats, areas in much higher demand, students turned away, sessions ended for being away, frequent extensions). Each suggestion shows the numbers it is based on, and nothing is changed automatically.

Students see **Suggested for you right now** (free seats that are well rated and allow longer sessions, plus the quietest time later today), can colour the floor plan by **rating** or **popularity**, and the focus timer shows details of their current seat.

## Before there is real data

Seat values are never made up. Until the library has a week of real bookings:

- **Every seat gets the longest session (4 h).** The popularity ranking only starts setting shorter limits on wanted seats once there are 7 days of real bookings.
- **Busy times come from the student survey.** The MUBAS library survey (40 students: morning 53%, afternoon 40%, evening 25%) is built in (`SURVEY_BUSY_HOURS` in `Backend/services/library.js`); it is collected data, so it is not a setting. Students see it as "From the student survey"; after the first week real bookings take over.
- **Ratings come only from students' own feedback** after their sessions. The floor plan's Rating and Popularity views appear once there is real data.

An earlier version could add a made-up "sample week". The server now removes any such records at start-up (inactive `@sample.invalid` accounts with their sessions and ratings); `npm --prefix Backend run sample-data:remove` does the same by hand.

## Run it

1. Start MySQL in XAMPP and create an empty `mubas_seats` database. The backend creates all tables on first start (importing `mubas_seats (1).sql` also still works).
2. Confirm the database credentials in `Backend/.env`.
3. Start the backend from the `Backend` folder with `npm.cmd start`.
4. Open `http://localhost:5000` in a browser.

On its first successful connection, the backend creates required settings, seed seats, and an administrator and librarian account when they do not already exist.

- On a local database (`DB_HOST=localhost`), demo passwords are used unless you set `ADMIN_PASSWORD` and `LIBRARIAN_PASSWORD` in `Backend/.env`.
- On a hosted database, the accounts are only created when `ADMIN_PASSWORD` and `LIBRARIAN_PASSWORD` are set in the host's environment variables.

Students create their own account from the sign-in page. Change staff passwords from **My profile** after the first sign-in.

## Tests

Integration tests run the real API against throwaway MySQL databases (created and dropped automatically), so they never touch real data. With MySQL running locally (XAMPP root user with no password, or set `TEST_DB_USER` / `TEST_DB_PASSWORD`):

```bash
cd Backend
npm test
```

- `tests/booking-flow.test.js` — reserve next, adding time, moving seats.
- `tests/camera-verification.test.js` — every camera/booking combination.
- `tests/panel-features.test.js` — advance booking, demand profiles, dynamic limits, seat search, feedback.
- `tests/user-management.test.js` — admins editing, deactivating, resetting passwords for, and deleting accounts.
- `tests/messages-away-qr.test.js` — messages, the away allowance (warning, automatic check-out, restore), QR check-in/out at the seat, reports and QR codes.
