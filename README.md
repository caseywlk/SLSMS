# MUBAS Smart Library Seat Management Frontend

This responsive browser interface implements the project design for the Student Portal, Librarian Dashboard, and Super Admin Panel. It reads and writes real records through the Express API and the `mubas_seats` MySQL database.

The interactive floor-plan view contains 618 individually selectable positions. It models the supplied partition geometry: the visual divider lines are physical partitions, while the selectable coloured blocks are the actual cubicles and computer stations.

- Ground Floor: 146 positions, including 14 computer stations (`GF-001`–`GF-146`)
- First Floor: 472 study cubicles (`FF-001`–`FF-472`)

## Booking and reception workflow

- A student reserves an available position **immediately**; there is no future start-time picker.
- A student has a separate 15-minute arrival window. The two-hour study session starts only after reception checks the student in.
- A late check-in during the additional 10-minute warning period is allowed, but that late time is deducted from the two-hour study allowance.
- The student reports to reception. Only a librarian or administrator can check a student in or out.
- After 15 minutes without a desk check-in, the system sends a final warning. If the student still has not arrived after another 10 minutes, it automatically releases the seat.
- Around 20 minutes before an active session ends, the student receives an alert and the map changes the position to **Almost free**.
- Reception staff can search for a student by registration number, name, or email, reserve a seat on their behalf, and complete the check-in or check-out.
- Students can enable an optional Pomodoro focus timer in **My profile**. It provides in-app focus and break alerts only after staff have checked the student in.

## Camera seat verification

Cameras confirm, they never change anything. A staff member can turn a phone into a camera from **Cameras → Use this phone as a camera**: point it at a group of seats, draw a box over each seat once, and start detection. People are detected on the phone itself; only seat codes with an occupied/free result are sent, never images or video.

The **Cameras** page compares each covered seat with its booking:

- Confirmed: a checked-in student is at their seat, or a free seat is empty.
- Needs checking: someone is sitting at a seat with no booking, at a reserved seat that is not checked in yet, or at an out-of-service seat; or a checked-in student has been away longer than the limit in **Settings → Camera checks** (10 minutes by default).
- Camera offline: no report from that camera for 3 minutes.

Nothing is released or changed automatically; librarians decide what to do. External detectors can also post results to `POST /api/camera/observations` with the header `x-camera-key` set to the `CAMERA_INGEST_KEY` environment variable:

```json
{
  "cameraName": "Ground-floor-west",
  "observations": [
    { "seatCode": "GF-001", "isOccupied": true, "confidence": 0.94 },
    { "seatCode": "GF-002", "isOccupied": false, "confidence": 0.91 }
  ]
}
```

## Run it

1. Start MySQL in XAMPP and create an empty `mubas_seats` database. The backend creates all tables on first start (importing `mubas_seats (1).sql` also still works).
2. Confirm the database credentials in `Backend/.env`.
3. Start the backend from the `Backend` folder with `npm.cmd start`.
4. Open `http://localhost:5000` in a browser.

On its first successful connection, the backend creates required settings, seed seats, and an administrator and librarian account when they do not already exist.

- On a local database (`DB_HOST=localhost`), demo passwords are used unless you set `ADMIN_PASSWORD` and `LIBRARIAN_PASSWORD` in `Backend/.env`.
- On a hosted database, the accounts are only created when `ADMIN_PASSWORD` and `LIBRARIAN_PASSWORD` are set in the host's environment variables.

Students create their own account from the sign-in page. Change staff passwords from **My profile** after the first sign-in.
