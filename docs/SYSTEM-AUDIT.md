# System Audit — MUBAS Smart Library Seat Management System (v1.0)

Date: 4 November 2026

## 1. Verdict
The system is **ready for a pilot with real users**: the 7 students and 2 library staff from the evaluation plan, then wider use.

- All features work end to end.
- 174 automated checks pass across 5 test suites.
- Every page loads without errors for all three roles.
- The audit found **11 problems**, and all of them are fixed (section 4).
- **3 decisions** are left for you (section 5). The most important is the session length: the report says 2 hours, the system currently gives up to 4.

## 2. How it was checked
1. **Code review.** I read every backend file (API routes, booking engine, sign-in, camera, messages, reports) and the main frontend logic.
2. **Automated tests.** 5 suites, 174 checks, each run against a throwaway copy of the database:
   - booking flow
   - camera verification
   - panel features
   - user management
   - messages, away-from-seat handling and QR codes
3. **Live walkthrough in the browser** as all three roles:
   - **Student:** register, sign in with the registration number, the floor plan before opening time, booking ahead, the QR scan page, messages, the phone layout.
   - **Librarian:** every page, reception desk search and check-in rules, replying to messages, reports, cameras, and being blocked from admin pages.
   - **Admin:** every page, saving settings, user management, printing QR codes.

   The test account and booking were deleted afterwards.

## 3. Does it do what Chapter 1 promised?

| Chapter 1 promise | In the system | Status |
|---|---|---|
| Check availability and book in advance | Live floor plans (618 seats, 2 floors), book now, later today or tomorrow, "Find me a seat" | ✅ |
| Mandatory check-in, automatic release | Check in at reception or by QR at the seat. Warning at 15 min, release at 20 min | ✅ |
| Tackle seat hoarding | Cameras check that the student is really at the seat. Away too long → session ends, seat freed. Reception can undo within 30 min | ✅ (goes beyond the plan) |
| Time-controlled usage | Session limits, warnings, "almost free", add-time window, automatic end | ✅ |
| Session length based on research (2 hours, ultradian rhythm) | Currently **up to 4 h** for every seat until real data, then 1–4 h by popularity | ⚠️ **Mismatch, see 5.1** |
| Seat types (cubicle, computer, socket) | Shown on the plan; filter by floor and socket | ✅ |
| Data for the library (peak times, occupancy) | Reports page: usage by hour, heat map, zones, no-shows, suggestions | ✅ |
| Three roles: student, librarian, super admin | All three, with permissions enforced on the server | ✅ |
| Web app for desktop and mobile | Responsive; checked at phone width | ✅ |
| Occupancy detection (sensors) | A phone or laptop camera "station" detects people at seats (on-device AI) | ✅ (camera instead of IoT sensors) |
| Pomodoro / productive study | Optional focus timer with break reminders | ✅ |
| Survey and interview findings used | Survey "time of day" answers drive the busy-times chart until real data exists | ✅ |

## 4. Problems found and fixed in this audit

| # | Problem | Effect before the fix | Fix |
|---|---|---|---|
| 1 | Bookings "now" were allowed while the library was closed | A student could reserve at 3 a.m. | Refused with "The library is closed now (open 07:00–00:00)…"; the app hides "Now" and offers the first opening slot |
| 2 | A booking without a chosen length always got the full limit | A 21:30 booking could run until 01:30 | Cut to closing time |
| 3 | A late check-in could push the session past closing | Session ran after the library closed | Capped at closing |
| 4 | "Add time" ignored closing time | Sessions extended past closing | Capped, with a clear message |
| 5 | Profile page accepted any email | Students could switch to a Gmail address, bypassing the MUBAS-only rule | Same name and email checks as registration |
| 6 | No limit on wrong passwords | Passwords could be guessed endlessly | 10 wrong attempts → 15-minute wait |
| 7 | Settings saved anything | A typo (e.g. closing "25:00") would break bookings | Only known settings with valid values are saved, and each save is logged |
| 8 | Admins could create two staff accounts with the same email | Duplicate logins | Refused |
| 9 | A deactivated librarian's camera station kept sending data for up to 8 h | Old sign-ins still trusted | Account checked on every camera report |
| 10 | When a sign-in expired, the app kept retrying in the background | Hundreds of silent errors, pages stopped updating | Returns to the sign-in page: "Your sign-in has expired" |
| 11 | Outdated wording | Some screens and messages still said "check in at the library desk" only; the README said "2 h 30 until 7 days of history" | Updated to mention QR, and the README corrected |

Added after the audit: **Sunday hours**. The library opens at 13:00 on Sundays (a setting); Sunday bookings, check-ins and the busy-times chart follow it.

Changed after the audit (your decisions):
- **Self check-in needs the seat camera.** A QR scan or typed seat code only checks in while the camera sees someone at the seat. With no working camera (none, or not reporting for 3 minutes), the student must check in at reception. The library Wi-Fi fallback and its setting were removed.
- **No saved photos.** Scanning is live only; a typed seat code is allowed for broken phone cameras, since the seat camera still has to confirm the student.
- **Survey numbers** are fixed in the code, not a setting.

Also tidied:
- The server refuses to start without `JWT_SECRET`.
- Render's proxy is detected automatically.
- The notifications list is capped at 100.
- Releasing a seat records the check-out time.
- New tests cover all of the above.

## 5. Decisions left for you

### 5.1 Session length: 2 h (the report) or 4 h (the system)
Chapter 1 presents a research-based **two-hour** limit as a key contribution, saying it is "the first system of its kind" to do this. The system currently gives **4 hours** to every seat until there is a week of real data, as you asked earlier.

The limit is a setting, so no code change is needed either way:
- **To match the report:** Settings → *Longest session* = 120. Every seat then allows 2 h, and popular seats can go down to the shortest session.
- **To keep 4 h:** update Chapters 1, 2 and 5 to describe the popularity-based limits instead. They are arguably stronger: fair turnover where demand is high, long sessions where it is not.

### 5.2 Two unused settings
`allow_weekend_bookings` and `notifications_enabled` exist in the database but nothing reads them. Weekend booking is always allowed, and notifications are always on. Either leave them as they are, or ask and I'll add a weekend switch.

### 5.3 Not in the system (acceptable for a prototype, mention as future work)
- **Group discussion room and research areas:** Chapter 1 mentions them, but only cubicles and computer stations can be booked.
- **No "forgot password" email:** an admin resets the password and tells the student.
- **No native phone app:** this matches the scope ("future enhancement").
- **Single server process:** the wrong-password counter resets when the server restarts. That is fine for one library.
- **The camera sees a person, not who it is:** a friend sitting at the seat would let someone else check in. Face recognition is possible future work, but raises privacy concerns.
- **Belongings left behind** when a session ends automatically: waiting for the library's policy (collect at the desk, or "leave at your own risk").

## 6. Before going live (checklist)
1. **Database.** Create the hosted database (Aiven free MySQL). Put its details in Render's environment variables (`render.yaml` lists them).
2. **Staff passwords.** Set `ADMIN_PASSWORD` and `LIBRARIAN_PASSWORD` on the host, then change both after the first sign-in.
3. **Decide 5.1.** Set *Longest session* accordingly.
4. **Cameras.** Every seat students should self check-in at needs a camera station covering it; other seats use reception.
5. **Print the QR codes.** Use Seat QR codes in the admin menu, and stick each code on its seat.
6. **Keep the server awake.** Render's free plan sleeps after 15 minutes idle. Set an UptimeRobot check on `/api` every 5 minutes.
7. **Search engines.** Keep `ALLOW_SEARCH_INDEXING` off during the pilot.
8. **Usability test.** Run it with the 7 students and 2 staff, using the System Usability Scale.
