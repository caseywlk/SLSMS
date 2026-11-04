const api = async (path, options = {}) => {
  const token = localStorage.getItem("mubas_token");
  const response = await fetch(`/api${path}`, {
    ...options,
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  // An expired or deactivated sign-in: go back to the sign-in page instead of retrying in the background.
  if (response.status === 401 && token && state.user) {
    clearInterval(pomodoroInterval);
    stopStation({ forget: true });
    localStorage.removeItem("mubas_token");
    state.user = null;
    state.view = "login";
    render();
    throw new Error(data.error === "Invalid or expired token." ? "Your sign-in has expired. Please sign in again." : data.error || "Please sign in again.");
  }
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
};

const FLOOR_PLANS = {
  1: {
    name: "Ground Floor",
    capacity: 146,
    className: "ground-floor",
    zones: [
      {
        zone: "Upper-left cubicles",
        label: "Upper-left cubicles",
        x: 5,
        y: 13,
        w: 18,
        h: 14,
      },
      {
        zone: "Large left-side section",
        label: "Large left section",
        x: 5,
        y: 30,
        w: 25,
        h: 34,
      },
      {
        zone: "Upper-middle section",
        label: "Upper-middle section",
        x: 40,
        y: 14,
        w: 27,
        h: 23,
      },
      {
        zone: "Computer area · double-sided",
        label: "Computer stations",
        x: 5,
        y: 67,
        w: 24,
        h: 7,
        computer: true,
      },
      {
        zone: "Computer area · one-sided four",
        label: "Computer stations",
        x: 5,
        y: 75,
        w: 24,
        h: 7,
        computer: true,
      },
      {
        zone: "Computer area · one-sided two",
        label: "Computer stations",
        x: 5,
        y: 83,
        w: 15,
        h: 6,
        computer: true,
      },
    ],
    objects: [
      {
        kind: "wall",
        label: "Main reading enclosure",
        x: 32,
        y: 39,
        w: 39,
        h: 34,
      },
      { kind: "desk", label: "Service desk", x: 44, y: 72, w: 16, h: 4 },
      { kind: "desk", label: "Study table", x: 13, y: 89, w: 18, h: 8 },
      { kind: "wall", label: "Partition", x: 65, y: 25, w: 3, h: 10 },
      { kind: "door", label: "Entrance", x: 80, y: 68, w: 3, h: 23 },
    ],
  },
  2: {
    name: "First Floor",
    capacity: 472,
    className: "first-floor",
    zones: [
      {
        zone: "Far-left long section",
        label: "Far-left long section",
        x: 4,
        y: 13,
        w: 13,
        h: 61,
      },
      {
        zone: "Upper-left section",
        label: "Upper-left section",
        x: 22,
        y: 16,
        w: 12,
        h: 18,
      },
      {
        zone: "Upper-middle-left section",
        label: "Upper-middle-left section",
        x: 38,
        y: 20,
        w: 12,
        h: 15,
      },
      {
        zone: "Upper-middle-right section",
        label: "Upper-middle-right section",
        x: 53,
        y: 20,
        w: 12,
        h: 15,
      },
      {
        zone: "Upper-right section",
        label: "Upper-right section",
        x: 69,
        y: 16,
        w: 12,
        h: 18,
      },
      {
        zone: "Far-right long section",
        label: "Far-right long section",
        x: 84,
        y: 13,
        w: 12,
        h: 57,
      },
      {
        zone: "Bottom-left section",
        label: "Bottom-left section",
        x: 22,
        y: 82,
        w: 13,
        h: 11,
      },
      {
        zone: "Bottom-middle-left section",
        label: "Bottom-middle-left section",
        x: 40,
        y: 80,
        w: 11,
        h: 9,
      },
      {
        zone: "Bottom-middle-right section",
        label: "Bottom-middle-right section",
        x: 55,
        y: 80,
        w: 11,
        h: 9,
      },
      {
        zone: "Top one-sided three A",
        label: "Top cubicles",
        x: 22,
        y: 4,
        w: 10,
        h: 6,
      },
      {
        zone: "Top one-sided three B",
        label: "Top cubicles",
        x: 38,
        y: 4,
        w: 10,
        h: 6,
      },
      {
        zone: "Top one-sided four",
        label: "Top cubicles",
        x: 54,
        y: 4,
        w: 13,
        h: 6,
      },
    ],
    objects: [
      { kind: "wall", label: "Upper study rooms", x: 24, y: 1, w: 43, h: 2 },
      {
        kind: "open",
        label: "Open circulation area",
        x: 23,
        y: 39,
        w: 56,
        h: 37,
      },
      {
        kind: "desk",
        label: "Central service counter",
        x: 30,
        y: 63,
        w: 43,
        h: 10,
      },
      { kind: "desk", label: "Study tables", x: 24, y: 75, w: 54, h: 3 },
      { kind: "door", label: "Entry", x: 47, y: 94, w: 9, h: 2 },
    ],
  },
};

const state = {
  user: null,
  view: "overview",
  seats: [],
  bookings: [],
  notifications: [],
  users: [],
  reports: null,
  settings: null,
  preferences: { pomodoroEnabled: false, focusMinutes: 25, breakMinutes: 5 },
  bookingRules: {
    sessionDuration: 120,
    arrivalWindow: 15,
    releaseWarning: 10,
    sessionWarning: 15,
    extensionWindow: 10,
    maxExtension: 120,
  },
  selectedSeat: null,
  selectedFloor: 1,
  deskStudents: [],
  deskStudent: null,
  deskBooking: null,
  deskMode: false,
  menuOpen: false,
  timersOpen: false,
  verification: null,
  inbox: { threads: [], unread: 0 },
  thread: null,
  messageTo: null,
  peopleResults: [],
  scan: null,
  qrSheet: null,
  qrFloor: 1,
  reportDays: 30,
  mapColour: "status",
  pomodoro: { phase: "focus", secondsRemaining: null, running: false },
};
let pomodoroInterval = null;
const app = document.querySelector("#app");
const ICONS = {
  dot: '<circle cx="12" cy="12" r="4" fill="currentColor"/>',
  bell: '<path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  alert: '<path d="M12 3 2.5 20h19L12 3ZM12 9v4m0 3h.01"/>',
  seat: '<path d="M6 4h10a1 1 0 0 1 1 1v6H5V5a1 1 0 0 1 1-1ZM4 11h14v4H4zM6 15v5m10-5v5"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  map: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2ZM9 4v14m6-12v14"/>',
  calendar:
    '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4m8-4v4"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M10 2h4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  users:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7m2 3a6.5 6.5 0 0 1 3.5 5.5"/>',
  desk: '<circle cx="12" cy="6" r="3"/><path d="M6 14a6 6 0 0 1 12 0M3 14h18v3H3zM5 17v4m14-4v4"/>',
  camera:
    '<path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="4"/>',
  chart: '<path d="M3 20h18M6 16v-5m5 5V6m5 10V9"/>',
  sliders:
    '<path d="M4 6h9m4 0h3M4 12h3m4 0h9M4 18h11m4 0h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  logout:
    '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5m5 5H4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronUp: '<path d="m6 15 6-6 6 6"/>',
  arrowLeft: '<path d="M19 12H5m6-6-6 6 6 6"/>',
  monitor:
    '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8m-4-4v4"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Z"/>',
  message: '<path d="M4 5h16v11H9l-5 4V5Z"/><path d="M8 9h8M8 12h5"/>',
  qr: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM21 14v.01M14 21h.01M17 21h4v-4"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3l-5.5 2.9 1-6.2L3 9.6l6.2-.9L12 3Z"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
};
const icon = (name) =>
  `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.dot}</svg>`;
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>\"]/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char],
  );
const dateValue = (value) =>
  value instanceof Date ? value : new Date(String(value).replace(" ", "T"));
const formatDate = (value) =>
  value
    ? dateValue(value).toLocaleString([], {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";
const floorLabel = (floor) =>
  FLOOR_PLANS[Number(floor)]?.name || `Floor ${floor}`;
const statusLabel = (status) =>
  ({
    booked: "Reserved",
    upcoming: "Reserved",
    active: "Active",
    "no-show": "No-show",
    almostfree: "Almost free",
    out_of_service: "Out of service",
  })[status] ||
  String(status || "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
const activeBooking = () =>
  state.bookings.find((item) => item.status === "active") ||
  state.bookings.find((item) => item.status === "upcoming");
const nextSeatBooking = () =>
  activeBooking()?.status === "active"
    ? state.bookings.find((item) => item.status === "upcoming")
    : null;
// The seat QR scanner is only offered while the student has a booking to check in to (or a session to manage).
const hasBookingToScan = () => state.bookings.some((booking) => ["upcoming", "active"].includes(booking.status));
const isStaff = () => ["librarian", "admin"].includes(state.user?.role);
const rules = () => state.bookingRules;
const formatTimer = (seconds) =>
  `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
const formatClock = (seconds) => {
  const total = Math.max(0, seconds);
  const pad = (number) => String(number).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  return hours
    ? `${hours}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`
    : `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
};
const minutesRemaining = (value) =>
  Math.max(0, Math.ceil((dateValue(value).getTime() - Date.now()) / 60000));
const secondsRemaining = (value) =>
  Math.max(0, Math.ceil((dateValue(value).getTime() - Date.now()) / 1000));
const formatCountdown = (seconds) => {
  const total = Math.max(0, seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainingSeconds = total % 60;
  return hours
    ? `${hours}h ${String(minutes).padStart(2, "0")}m`
    : `${minutes}m ${String(remainingSeconds).padStart(2, "0")}s`;
};

function seatTiming(seat) {
  if (seat.bookingStatus === "upcoming" && seat.bookingCreatedAt) {
    const bookedAt = dateValue(seat.bookingHoldFrom || seat.bookingCreatedAt);
    const warningAt = new Date(
      bookedAt.getTime() + rules().arrivalWindow * 60000,
    );
    const releaseAt = new Date(
      warningAt.getTime() + rules().releaseWarning * 60000,
    );
    if (Date.now() < warningAt.getTime())
      return {
        type: "checkin",
        label: "Check in",
        deadline: warningAt,
        seconds: secondsRemaining(warningAt),
      };
    return {
      type: "release",
      label: "Release",
      deadline: releaseAt,
      seconds: secondsRemaining(releaseAt),
    };
  }
  if (seat.bookingStatus === "active" && seat.sessionEnd)
    return {
      type: "session",
      label: "Time left",
      deadline: dateValue(seat.sessionEnd),
      seconds: secondsRemaining(seat.sessionEnd),
    };
  return null;
}

function displaySeatStatus(seat) {
  const timing = seatTiming(seat);
  const ending =
    timing?.type === "session" && timing.seconds <= rules().sessionWarning * 60;
  // In the almost-free window another student may reserve the seat next; once they do, it shows as reserved.
  if (seat.status === "almostfree" || (seat.status === "occupied" && ending))
    return Number(seat.hasNextBooking) ? "booked" : "almostfree";
  return seat.status;
}

const isWaitingForSeat = (booking) =>
  booking?.status === "upcoming" &&
  booking.holdFrom &&
  dateValue(booking.holdFrom).getTime() > Date.now();
// An advance booking (later today or tomorrow), as opposed to "reserve next", which starts within minutes.
const isAdvanceBooking = (booking) =>
  isWaitingForSeat(booking) &&
  dateValue(booking.holdFrom) - dateValue(booking.createdAt) > (rules().sessionWarning + 5) * 60000;
const holdLabel = (booking) => slotLabel(String(booking.holdFrom).slice(0, 16).replace(" ", "T"));
const sessionLimitOf = (booking) => Number(booking?.sessionLimitMinutes) || longestSession();
const bookingTimeText = (booking) =>
  isAdvanceBooking(booking)
    ? `Booked for ${holdLabel(booking)}`
    : isWaitingForSeat(booking)
    ? `Seat frees in ${formatCountdown(secondsRemaining(booking.holdFrom))}`
    : booking.status === "upcoming"
      ? timingText(
          { bookingStatus: "upcoming", bookingCreatedAt: booking.createdAt, bookingHoldFrom: booking.holdFrom },
          true,
        )
      : `${formatCountdown(secondsRemaining(booking.sessionEnd))} left in session`;
const formatMinutes = (minutes) =>
  [Math.floor(minutes / 60) ? `${Math.floor(minutes / 60)} h` : "", minutes % 60 ? `${minutes % 60} min` : ""].filter(Boolean).join(" ") || "0 min";

// "Add more time" controls for a checked-in session, shown in its final minutes when nobody is queued.
const inFinalWindow = (booking) => {
  const secondsLeft = secondsRemaining(booking.sessionEnd);
  return secondsLeft > 0 && secondsLeft <= rules().extensionWindow * 60;
};
// A checked-in student whose seat is reserved next may book another seat in the final minutes.
const canMoveSeat = (booking, hasNextSeat) =>
  booking?.status === "active" && Number(booking.nextBooked) && inFinalWindow(booking) && !hasNextSeat;

function extendPanel(booking, hasNextSeat = false) {
  if (booking?.status !== "active") return "";
  return `<div data-extend-mode="${inFinalWindow(booking) ? "window" : "before"}">${extendPanelBody(booking, hasNextSeat)}</div>`;
}

function extendPanelBody(booking, hasNextSeat) {
  const allowance = rules().maxExtension - Number(booking.extendedMinutes || 0);
  const inWindow = inFinalWindow(booking);
  if (Number(booking.nextBooked)) {
    if (hasNextSeat) return "";
    if (!inWindow)
      return note("alert", "Seat reserved next", `<p>Another student has reserved this seat for when this session ends, so it can’t be extended. In the last ${rules().extensionWindow} minutes you can book another available seat to keep studying.</p>`, "warning");
    const moveButton = isStaff()
      ? `<button class="primary-button" data-action="desk-choose-seat">${icon("map")}Move to another seat</button>`
      : `<button class="primary-button" data-view="seats">${icon("map")}Find another seat</button>`;
    return `<div class="extend-panel move"><div><strong>${icon("alert")}Seat reserved next</strong><p>Another student has reserved this seat. Book another available seat to keep studying — it’s held from when this session ends.</p></div><div class="extend-options">${moveButton}</div></div>`;
  }
  if (allowance <= 0)
    return note("clock", "Maximum extra time used", `<p>This session already has the full ${formatMinutes(rules().maxExtension)} of extra time.</p>`);
  if (!inWindow)
    return `<p class="extend-hint">${icon("clock")}In the last ${rules().extensionWindow} minutes you can add up to ${formatMinutes(allowance)} more, if nobody reserves this seat next.</p>`;
  const options = [30, 60, 90, 120].filter((minutes) => minutes <= allowance);
  if (!options.length || options[options.length - 1] < allowance) options.push(allowance);
  return `<div class="extend-panel"><div><strong>${icon("clock")}Need more time?</strong><p>Nobody has reserved this seat next. Add up to ${formatMinutes(allowance)}.</p></div><div class="extend-options">${options.map((minutes) => `<button class="secondary-button" data-action="extend-session" data-id="${booking.id}" data-minutes="${minutes}">+ ${formatMinutes(minutes)}</button>`).join("")}</div></div>`;
}

function timingText(seat, detailed = false) {
  const timing = seatTiming(seat);
  if (!timing) return "";
  const time = formatCountdown(timing.seconds);
  if (detailed) {
    if (timing.type === "checkin") return `${time} left to check in`;
    if (timing.type === "release") return `${time} before release`;
    return `${time} left in the study session`;
  }
  return timing.type === "checkin"
    ? `CI ${time}`
    : timing.type === "release"
      ? `REL ${time}`
      : time;
}

function toast(message, type = "success") {
  const region = document.querySelector("#toast-region");
  region.innerHTML = `<div class="toast ${type}" role="status"><span class="toast-icon">${icon(type === "success" ? "check" : "info")}</span><p>${esc(message)}</p></div>`;
  setTimeout(() => {
    region.innerHTML = "";
  }, 4500);
}

function resetPomodoro() {
  state.pomodoro.phase = "focus";
  state.pomodoro.secondsRemaining =
    Number(state.preferences.focusMinutes || 25) * 60;
  state.pomodoro.running = false;
  clearInterval(pomodoroInterval);
  pomodoroInterval = null;
}

function updateTimerDisplay() {
  const display = document.querySelector("#pomodoro-time");
  const label = document.querySelector("#pomodoro-phase");
  const control = document.querySelector('[data-action="pomodoro-toggle"]');
  if (display)
    display.textContent = formatTimer(
      state.pomodoro.secondsRemaining ??
        Number(state.preferences.focusMinutes) * 60,
    );
  if (label)
    label.textContent =
      state.pomodoro.phase === "focus" ? "Focus session" : "Break time";
  if (control)
    control.textContent = state.pomodoro.running
      ? "Pause timer"
      : "Start timer";
}

function togglePomodoro() {
  if (!state.preferences.pomodoroEnabled)
    return toast("Enable Pomodoro in your profile first.", "info");
  if (state.pomodoro.secondsRemaining === null) resetPomodoro();
  state.pomodoro.running = !state.pomodoro.running;
  if (state.pomodoro.running) {
    pomodoroInterval = setInterval(() => {
      state.pomodoro.secondsRemaining -= 1;
      if (state.pomodoro.secondsRemaining <= 0) {
        state.pomodoro.phase =
          state.pomodoro.phase === "focus" ? "break" : "focus";
        state.pomodoro.secondsRemaining =
          Number(
            state.pomodoro.phase === "focus"
              ? state.preferences.focusMinutes
              : state.preferences.breakMinutes,
          ) * 60;
        toast(
          state.pomodoro.phase === "break"
            ? "Focus session complete. Take a short break."
            : "Break complete. Begin your next focus session.",
        );
      }
      updateTimerDisplay();
    }, 1000);
  } else {
    clearInterval(pomodoroInterval);
    pomodoroInterval = null;
  }
  updateTimerDisplay();
}

function updateSeatTimers() {
  // Redraw when a session enters (or leaves) its add-time window, so the buttons appear on time.
  const extendTarget =
    state.view === "overview" ? activeBooking() : state.view === "desk" ? state.deskBooking : null;
  const shownMode = document.querySelector("[data-extend-mode]")?.dataset.extendMode;
  if (
    extendTarget?.status === "active" &&
    shownMode &&
    shownMode !== (inFinalWindow(extendTarget) ? "window" : "before")
  )
    return render();
  document.querySelectorAll("[data-seat-timer]").forEach((element) => {
    const seat = state.seats.find(
      (item) => Number(item.id) === Number(element.dataset.seatTimer),
    );
    if (!seat) return;
    const timing = seatTiming(seat);
    element.textContent = timing ? timingText(seat) : "";
    element.hidden = !timing;
  });
  document.querySelectorAll("[data-live-seat-time]").forEach((element) => {
    const seat = state.seats.find(
      (item) => Number(item.id) === Number(element.dataset.liveSeatTime),
    );
    if (seat) element.textContent = timingText(seat, true) || "No live timer";
  });
  document.querySelectorAll(".map-seat[data-seat]").forEach((button) => {
    const seat = state.seats.find(
      (item) => Number(item.id) === Number(button.dataset.seat),
    );
    if (!seat) return;
    const status = displaySeatStatus(seat);
    ["booked", "occupied", "almostfree"].forEach((name) =>
      button.classList.toggle(name, name === status),
    );
    button.title = `${seat.code} · ${statusLabel(status)}${timingText(seat, true) ? ` · ${timingText(seat, true)}` : ""}`;
  });
  const current = activeBooking();
  const ring = document.querySelector("[data-booking-ring]");
  if (ring && current) {
    const clock = bookingClock(current);
    ring.className = `countdown-ring ${clock.tone}`;
    ring
      .querySelector(".ring-value")
      .setAttribute(
        "stroke-dashoffset",
        RING_LENGTH *
          (1 - Math.min(1, clock.seconds / Math.max(1, clock.total))),
      );
    ring.querySelector("[data-booking-clock]").textContent = formatClock(
      clock.seconds,
    );
    ring.querySelector("[data-booking-clock-label]").textContent = clock.label;
  }
  document
    .querySelectorAll('[data-booking-timer="current"]')
    .forEach((element) => {
      if (!current) return;
      element.textContent =
        current.status === "upcoming"
          ? timingText(
              {
                bookingStatus: "upcoming",
                bookingCreatedAt: current.createdAt, bookingHoldFrom: current.holdFrom,
              },
              true,
            )
          : `${formatCountdown(secondsRemaining(current.sessionEnd))} left in the study session`;
    });
  document.querySelectorAll("[data-booking-time]").forEach((element) => {
    const booking = state.bookings.find(
      (item) => Number(item.id) === Number(element.dataset.bookingTime),
    );
    if (!booking) return;
    element.textContent = bookingTimeText(booking);
  });
}

async function loadData() {
  const requests = [api("/seats"), api("/notifications")];
  if (state.user.role === "student")
    requests.push(api("/bookings/my"), api("/auth/preferences"), api("/seats/demand"));
  if (isStaff()) requests.push(api("/admin/verification"));
  if (state.user.role === "admin")
    requests.push(
      api("/admin/users"),
      api("/admin/settings"),
    );
  const wantsReport = isStaff() && (state.view === "reports" || (state.user.role === "admin" && state.view === "overview"));
  requests.push(api("/messages"), wantsReport ? api(`/admin/reports?days=${state.reportDays}`) : Promise.resolve(null));
  const results = await Promise.all(requests);
  state.inbox = results[results.length - 2];
  if (results[results.length - 1]) state.reports = results[results.length - 1];
  state.seats = results[0].seats || [];
  state.bookingRules = results[0].bookingRules || state.bookingRules;
  state.serverNow = results[0].serverNow || null;
  state.demandReady = Boolean(results[0].demandReady);
  state.notifications = results[1].notifications || [];
  let index = 2;
  if (state.user.role === "student") {
    state.bookings = results[index++].bookings || [];
    state.preferences = {
      ...state.preferences,
      ...(results[index++].preferences || {}),
    };
    // Keep the day the student picked (today/tomorrow) when the page refreshes.
    const demand = results[index++];
    if (!state.demand || state.demand.day === demand.day) state.demand = demand;
    if (state.pomodoro.secondsRemaining === null) resetPomodoro();
  }
  if (isStaff()) state.verification = results[index++];
  if (state.user.role === "admin") {
    state.users = results[index++].users || [];
    state.settings = results[index++].settings || {};
  }
}

const ROLE_LABELS = {
  student: "Student",
  librarian: "Librarian",
  admin: "Administrator",
};
const VIEW_TITLES = {
  overview: "Overview",
  seats: "Floor plans",
  booking: "My booking",
  pomodoro: "Focus timer",
  notifications: "Notifications",
  profile: "My profile",
  desk: "Reception desk",
  cameras: "Cameras",
  station: "Camera station",
  users: "Users",
  reports: "Reports",
  settings: "Settings",
  messages: "Messages",
  scan: "Seat QR code",
  qr: "Seat QR codes",
};
const NOTICE_ICONS = {
  confirmation: "check",
  alert: "alert",
  release: "x",
  cancellation: "x",
};
const LEGEND = [
  ["available", "Available"],
  ["booked", "Reserved"],
  ["occupied", "Occupied"],
  ["almostfree", "Almost free"],
  ["out_of_service", "Out of service"],
  ["computer", "Computer station"],
];
const RING_LENGTH = 326.73;

const initials = (name) =>
  String(name || "U")
    .split(" ")
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
const sentenceCase = (value) => {
  const text = String(value || "");
  return text ? text[0].toUpperCase() + text.slice(1) : "";
};
const greeting = () => {
  const hour = new Date().getHours();
  return hour < 12
    ? "Good morning"
    : hour < 17
      ? "Good afternoon"
      : "Good evening";
};
const brandMarkup = (className = "") =>
  `<div class="brand ${className}"><span class="crest" aria-hidden="true">M</span><div><strong>MUBAS</strong><small>Library Seat Management</small></div></div>`;
const legend = () =>
  `<div class="legend">${LEGEND.map(([key, label]) => `<span><i class="${key}"></i>${label}</span>`).join("")}</div>`;
const emptyState = (iconName, title, text, action = "") =>
  `<div class="empty-state"><div class="empty-icon">${icon(iconName)}</div><h2>${title}</h2><p>${text}</p>${action}</div>`;
const note = (iconName, title, text, tone = "") =>
  `<div class="note ${tone}">${icon(iconName)}<div><strong>${title}</strong>${text}</div></div>`;

function bookingClock(booking) {
  if (isAdvanceBooking(booking))
    return {
      seconds: secondsRemaining(booking.holdFrom),
      total: Math.max(60, (dateValue(booking.holdFrom) - dateValue(booking.createdAt)) / 1000),
      label: "until your booking",
      tone: "session",
    };
  if (isWaitingForSeat(booking))
    return {
      seconds: secondsRemaining(booking.holdFrom),
      total: rules().sessionWarning * 60,
      label: "until seat frees",
      tone: "checkin",
    };
  if (booking.status === "upcoming") {
    const timing = seatTiming({
      bookingStatus: "upcoming",
      bookingCreatedAt: booking.createdAt, bookingHoldFrom: booking.holdFrom,
    });
    const checkin = timing.type === "checkin";
    return {
      seconds: timing.seconds,
      total: (checkin ? rules().arrivalWindow : rules().releaseWarning) * 60,
      label: checkin ? "to check in" : "before release",
      tone: checkin ? "checkin" : "release",
    };
  }
  const seconds = secondsRemaining(booking.sessionEnd);
  return {
    seconds,
    total: Math.max(seconds, (Number(booking.requestedMinutes) || sessionLimitOf(booking)) * 60 + Number(booking.extendedMinutes || 0) * 60),
    label: "study time left",
    tone: seconds <= rules().sessionWarning * 60 ? "ending" : "session",
  };
}

function ringMarkup(clock) {
  const offset =
    RING_LENGTH * (1 - Math.min(1, clock.seconds / Math.max(1, clock.total)));
  return `<div class="countdown-ring ${clock.tone}" data-booking-ring><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="ring-track" cx="60" cy="60" r="52"/><circle class="ring-value" cx="60" cy="60" r="52" stroke-dasharray="${RING_LENGTH}" stroke-dashoffset="${offset}"/></svg><div class="ring-center"><strong data-booking-clock>${formatClock(clock.seconds)}</strong><span data-booking-clock-label>${clock.label}</span></div></div>`;
}

function authPage() {
  const register = state.view === "register";
  const capacity = Object.values(FLOOR_PLANS).reduce(
    (total, plan) => total + plan.capacity,
    0,
  );
  const fields = register
    ? '<label>Full name<input name="fullName" required maxlength="100" autocomplete="name" placeholder="e.g. Chikondi Banda" /></label><label>Registration number<input name="studentId" required maxlength="20" pattern="[A-Za-z]{2,5}(?:/| |-)[0-9]{2}(?:/| |-)[A-Za-z]{2,3}(?:/| |-)[0-9]{3}" title="As on your student ID, for example BIS/23/ME/019" placeholder="e.g. BIS/23/ME/019" autocomplete="off" /><small class="field-hint">As on your student ID, e.g. BIS/23/ME/019</small></label><label>MUBAS email<input name="email" type="email" required maxlength="100" autocomplete="email" pattern="(?:[A-Za-z0-9._]|-)+@[Mm][Uu][Bb][Aa][Ss][.][Aa][Cc][.][Mm][Ww]" title="Your MUBAS email address, ending in @mubas.ac.mw" placeholder="e.g. bis23-yourname@mubas.ac.mw" /><small class="field-hint">Only MUBAS email addresses (@mubas.ac.mw) can register.</small></label>'
    : '<label>Email or registration number<input name="identifier" required autocomplete="username" placeholder="you@mubas.ac.mw" /></label>';
  app.innerHTML = `<main class="auth-page"><section class="auth-showcase">${brandMarkup("brand-light")}<div class="showcase-copy"><p class="showcase-eyebrow">MUBAS Library</p><h2>Find a quiet seat.<br />Focus on what matters.</h2><p>Reserve study cubicles and computer stations across both library floors, check in by scanning the code on your seat or at reception, and get alerts before your session ends.</p></div><ul class="showcase-points"><li>${icon("map")}<span><strong>${capacity} study positions</strong><small>Live map of the ground and first floors</small></span></li><li>${icon("desk")}<span><strong>QR or reception check-in</strong><small>Scan the code on your seat, or check in at the desk</small></span></li><li>${icon("bell")}<span><strong>Timely alerts</strong><small>Arrival reminders and end-of-session warnings</small></span></li></ul><p class="showcase-foot">Malawi University of Business and Applied Sciences</p></section><section class="auth-panel"><div class="auth-card">${brandMarkup("auth-brand")}<p class="page-eyebrow">${register ? "New student" : "Sign in"}</p><h1>${register ? "Create your account" : "Welcome back"}</h1><p class="subheading">${register ? "Register with your MUBAS details to start reserving study spaces." : "Sign in to see live seats, your booking, and library updates."}</p><form id="auth-form" class="auth-form">${fields}<label>Password<input name="password" type="password" minlength="8" required autocomplete="${register ? "new-password" : "current-password"}" placeholder="At least 8 characters" /></label><button class="primary-button full-width large" type="submit">${register ? "Create account" : "Sign in"}</button></form><p class="auth-switch">${register ? "Already registered?" : "New to the library system?"} <button class="text-button" data-action="switch-auth">${register ? "Sign in instead" : "Create a student account"}</button></p></div></section></main>`;
}

function nav(view, label, iconName, badge = 0) {
  const active = state.view === view || (view === "cameras" && state.view === "station");
  return `<button class="nav-item ${active ? "active" : ""}" data-view="${view}" ${active ? 'aria-current="page"' : ""}>${icon(iconName)}<span>${label}</span>${badge ? `<em class="nav-badge">${badge}</em>` : ""}</button>`;
}
function navGroup(title, items) {
  return `<div class="nav-group"><p class="sidebar-label">${title}</p><nav class="nav-list">${items.join("")}</nav></div>`;
}

function shell(content) {
  const unread = state.notifications.filter((item) => !item.isRead).length;
  const account = navGroup("Account", [
    nav("messages", "Messages", "message", state.inbox?.unread || 0),
    nav("notifications", "Notifications", "bell", unread),
    nav("profile", "My profile", "user"),
  ]);
  const menu =
    state.user.role === "student"
      ? `${navGroup("Study", [nav("overview", "Overview", "grid"), nav("seats", "Floor plans", "map"), nav("booking", "My booking", "calendar"), ...(hasBookingToScan() ? [nav("scan", "Scan seat QR", "qr")] : []), nav("pomodoro", "Focus timer", "timer")])}${account}`
      : `${navGroup("Operations", [nav("overview", "Dashboard", "grid"), nav("desk", "Reception desk", "desk"), nav("seats", "Floor plans", "map"), nav("cameras", "Cameras", "camera", state.verification?.summary?.alerts || 0)])}${state.user.role === "admin" ? navGroup("Administration", [nav("users", "Users", "users"), nav("reports", "Reports", "chart"), nav("qr", "Seat QR codes", "qr"), nav("settings", "Settings", "sliders")]) : navGroup("Insights", [nav("reports", "Reports", "chart")])}${account}`;
  const today = new Date().toLocaleDateString([], {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  app.innerHTML = `<div class="app-shell"><aside class="sidebar ${state.menuOpen ? "open" : ""}">${brandMarkup()}<div class="sidebar-nav">${menu}</div><div class="sidebar-bottom"><button class="user-card" data-view="profile"><span class="user-avatar">${esc(initials(state.user.fullName))}</span><span class="user-meta"><strong>${esc(state.user.fullName)}</strong><small>${esc(ROLE_LABELS[state.user.role] || state.user.role)}</small></span></button><button class="nav-item logout" data-action="logout">${icon("logout")}<span>Sign out</span></button></div></aside><button class="menu-overlay ${state.menuOpen ? "open" : ""}" data-action="close-menu" aria-label="Close menu"></button><main class="main-content"><header class="topbar"><button class="menu-button" data-action="toggle-menu" aria-label="Open menu" aria-expanded="${state.menuOpen}">${icon("menu")}</button><div class="crumb"><span>MUBAS Library</span>${icon("chevron")}<strong>${state.view === "overview" && isStaff() ? "Dashboard" : VIEW_TITLES[state.view] || "Overview"}</strong></div><div class="top-actions"><span class="today">${icon("calendar")}${today}</span><button class="icon-button" data-view="notifications" aria-label="Notifications${unread ? `, ${unread} unread` : ""}">${icon("bell")}${unread ? `<i>${unread}</i>` : ""}</button><button class="avatar" data-view="profile" aria-label="Open profile">${esc(initials(state.user.fullName))}</button></div></header><section class="page-content">${content}</section></main></div>`;
}

function header(label, title, description, action = "") {
  return `<div class="page-heading"><div><p class="page-eyebrow">${esc(label)}</p><h1>${title}</h1><p class="subheading">${description}</p></div>${action ? `<div class="page-actions">${action}</div>` : ""}</div>`;
}
function stats(cards) {
  return `<div class="stats-grid">${cards.map(([label, value, detail, tone, iconName]) => `<article class="stat-card ${tone}"><div class="stat-icon">${icon(iconName)}</div><div><p>${label}</p><strong>${esc(value)}</strong><span>${esc(detail)}</span></div></article>`).join("")}</div>`;
}
function floorSeats() {
  return state.seats.filter(
    (seat) => Number(seat.floor) === state.selectedFloor,
  );
}
function seatButton(seat) {
  const status = displaySeatStatus(seat);
  const timer = timingText(seat);
  const heat = seatHeat(seat);
  return `<button class="map-seat ${esc(status)} ${heat === null ? "" : `heat heat-${heat}`} ${seat.type === "computer" ? "computer-station" : ""} ${state.selectedSeat === seat.id ? "selected" : ""}" data-seat="${seat.id}" title="${esc(seat.code)} · ${esc(statusLabel(status))}${timer ? ` · ${esc(timingText(seat, true))}` : ""}" aria-label="${esc(seat.code)}, ${esc(statusLabel(status))}"><span>${esc(seat.code.split("-")[1])}</span><small class="seat-timer" data-seat-timer="${seat.id}" ${timer ? "" : "hidden"}>${esc(timer)}</small></button>`;
}

function seatingRows(seats, style) {
  const rows = [...new Set(seats.map((seat) => Number(seat.layoutRow)))].sort(
    (a, b) => a - b,
  );
  return rows
    .map((row) => {
      const rowSeats = seats.filter((seat) => Number(seat.layoutRow) === row);
      const north = rowSeats
        .filter((seat) => seat.layoutSide === "north")
        .sort((a, b) => Number(a.layoutPosition) - Number(b.layoutPosition));
      const south = rowSeats
        .filter((seat) => seat.layoutSide === "south")
        .sort((a, b) => Number(a.layoutPosition) - Number(b.layoutPosition));
      const seatLine = (items) =>
        `<div class="seat-line" style="--seat-count:${items.length}">${items.map(seatButton).join("")}</div>`;
      return style === "double-sided"
        ? `<div class="plan-row double-sided-row">${seatLine(north)}<div class="seat-partition"></div>${seatLine(south)}</div>`
        : `<div class="plan-row one-sided-row">${seatLine(north)}<div class="seat-partition"></div></div>`;
    })
    .join("");
}

function floorObject(object) {
  return `<div class="plan-object ${esc(object.kind)}" style="--x:${object.x}%;--y:${object.y}%;--w:${object.w}%;--h:${object.h}%"><span>${esc(object.label)}</span></div>`;
}
function planZone(definition, seats) {
  const style = seats[0]?.layoutStyle || "one-sided";
  const rows = new Set(seats.map((seat) => seat.layoutRow)).size || 1;
  return `<section class="plan-zone ${style} ${definition.computer ? "computer-zone" : ""}" style="--x:${definition.x}%;--y:${definition.y}%;--w:${definition.w}%;--h:${definition.h}%;--row-count:${rows}"><div class="zone-title">${esc(definition.label)} <span>${seats.length}</span></div><div class="zone-rows">${seatingRows(seats, style)}</div></section>`;
}

function movePolicy(booking) {
  return note("clock", "Move to this seat", `<p>Your seat is reserved by someone else next. This seat is held for you from when your session ends (${formatDate(booking.sessionEnd)}). Check in at reception within ${rules().arrivalWindow} minutes — that ends your current session.</p>`);
}

function reserveNextPolicy(seat) {
  return note("clock", "Reserve next", `<p>This session ends at ${formatDate(seat.sessionEnd)}. Your ${rules().arrivalWindow}-minute check-in window starts when the seat frees, so you won’t lose time waiting.</p>`);
}

function reservationPolicy() {
  return note(
    "info",
    "Immediate reservation",
    `<p>Your ${rules().arrivalWindow}-minute arrival window starts now. Your study time (chosen below) starts when you check in: scan the QR code on the seat, or go to reception. Arriving during the final ${rules().releaseWarning} minutes reduces it.</p>`,
  );
}

function seatInspector() {
  const seat = state.seats.find((item) => item.id === state.selectedSeat);
  if (!seat)
    return `<aside class="seat-inspector empty-inspector"><div class="empty-icon">${icon("seat")}</div><h2>${state.deskMode ? "Choose a seat" : "Select a position"}</h2><p>${state.deskMode ? `Pick a green position on the map for ${esc(state.deskStudent?.fullName || "the student")}.` : "Click any cubicle or computer station on the map to see its live status and details."}</p></aside>`;
  const status = displaySeatStatus(seat);
  const reservable = status === "available" || status === "almostfree";
  const myBooking = state.user.role === "student" ? activeBooking() : null;
  const moving = canMoveSeat(myBooking, Boolean(nextSeatBooking()));
  const canReserve =
    state.user.role === "student" && reservable && (!myBooking || moving) && myBooking?.seatId !== seat.id && libraryOpenNow();
  const canDeskReserve =
    state.deskMode && isStaff() && reservable && state.deskStudent && libraryOpenNow();
  // Booking ahead (later today or tomorrow) works for any seat in service, even one in use now.
  const canBookAhead = state.user.role === "student" && !myBooking && status !== "out_of_service";
  const canDeskAhead = state.deskMode && isStaff() && state.deskStudent && status !== "out_of_service";
  const finderWhen = finderState().when;
  const defaultWhen = (allowNow) => (finderWhen === "now" && !allowNow ? firstSlotValue() : finderWhen);
  const chosenWhen = defaultWhen(canReserve);
  const later = !moving && chosenWhen && chosenWhen !== "now";
  const deskWhen = defaultWhen(canDeskReserve);
  const deskLater = deskWhen && deskWhen !== "now";
  const seatMax = Number(seat.maxSessionMinutes) || longestSession();
  const lengthField = `<label class="when-label">How long?${durationPicker(finderState().duration, seatMax)}<small class="duration-hint">${esc(fairShareText(seat))} You get exactly the time you choose.</small></label>`;
  const reserveLabel = moving
    ? `Move to ${esc(seat.code)}`
    : later
      ? `Book ${esc(seat.code)} for ${slotLabel(chosenWhen)}`
      : status === "almostfree"
      ? `Reserve ${esc(seat.code)} next`
      : `Reserve ${esc(seat.code)} now`;
  const kind = seat.type === "computer" ? "Computer station" : "Study cubicle";
  const details = [
    ["Floor", floorLabel(seat.floor)],
    ["Zone", seat.zone],
    ["Arrangement", sentenceCase(seat.layoutStyle)],
    ["Type", kind],
    ...(seatTiming(seat) ? [["Live timer", timingText(seat, true)]] : []),
  ];
  return `<aside class="seat-inspector"><div class="inspector-top"><div class="seat-id-badge ${esc(status)} ${seat.type === "computer" ? "computer-station" : ""}">${icon(seat.type === "computer" ? "monitor" : "seat")}${esc(seat.code)}</div><span class="status-pill ${esc(status)}">${esc(statusLabel(status))}</span></div><h2>${kind}</h2><dl>${details.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd ${label === "Live timer" ? `data-live-seat-time="${seat.id}"` : ""}>${esc(value)}</dd></div>`).join("")}</dl>${seatInsights(seat)}${canReserve || canBookAhead ? `${moving ? movePolicy(myBooking) : later ? advancePolicy(chosenWhen) : status === "almostfree" ? reserveNextPolicy(seat) : reservationPolicy()}<form id="reserve-form" class="reserve-form">${moving ? "" : `<label class="when-label">When?${whenSelect(chosenWhen, canReserve, status === "almostfree" ? "When it frees" : "Now")}</label>`}${lengthField}<button class="primary-button full-width large" type="submit">${icon("check")}${reserveLabel} · ${formatMinutes(clampDuration(finderState().duration, seatMax))}</button></form>` : ""}${canDeskReserve || canDeskAhead ? `<div class="desk-student-chip"><span class="user-avatar small">${esc(initials(state.deskStudent.fullName))}</span><span><strong>${esc(state.deskStudent.fullName)}</strong><small>${esc(state.deskStudent.registrationNumber || state.deskStudent.email)}</small></span></div>${deskLater ? advancePolicy(deskWhen) : status === "almostfree" ? reserveNextPolicy(seat) : ""}<form id="desk-reserve-form" class="reserve-form"><label class="when-label">When?${whenSelect(deskWhen, canDeskReserve, status === "almostfree" ? "When it frees" : "Now")}</label>${lengthField}<button class="primary-button full-width large" type="submit">${icon("check")}${deskLater ? `Book ${esc(seat.code)} for ${slotLabel(deskWhen)}` : `Reserve ${esc(seat.code)} for student`}</button></form>` : ""}${state.user.role === "student" && !canReserve && !canBookAhead ? `<p class="inspector-note">${myBooking?.seatId === seat.id ? "This is your seat." : myBooking && reservable ? "You already have a reservation. If someone reserves your seat next, you can book another seat in your last " + rules().extensionWindow + " minutes." : status === "booked" && Number(seat.hasNextBooking) ? "Another student has already reserved this seat next." : "Only available or almost-free positions can be reserved. Choose a green or yellow seat."}</p>` : ""}${isStaff() && !state.deskMode && status !== "available" && status !== "out_of_service" ? `<button class="danger-button full-width" data-action="release-seat" data-id="${seat.id}">Release reservation</button>` : ""}${isStaff() && !state.deskMode && status === "available" ? `<button class="secondary-button full-width" data-action="disable-seat" data-id="${seat.id}">Mark out of service</button>` : ""}${isStaff() && !state.deskMode && status === "out_of_service" ? `<button class="primary-button full-width" data-action="enable-seat" data-id="${seat.id}">Return to service</button>` : ""}</aside>`;
}

function liveSeatTimers(seats) {
  const liveSeats = seats
    .filter((seat) => seatTiming(seat))
    .sort((a, b) => seatTiming(a).seconds - seatTiming(b).seconds);
  if (!liveSeats.length) return "";
  const count = (status) =>
    liveSeats.filter((seat) => displaySeatStatus(seat) === status).length;
  return `<section class="live-timers ${state.timersOpen ? "open" : ""}"><div class="live-timers-head"><div class="live-timers-title">${icon("clock")}<div><h2>${liveSeats.length} ${liveSeats.length === 1 ? "seat" : "seats"} on a live timer</h2><p>${count("booked")} awaiting check-in · ${count("occupied")} in session · ${count("almostfree")} almost free</p></div></div><button class="secondary-button small" data-action="toggle-timers" aria-expanded="${Boolean(state.timersOpen)}">${state.timersOpen ? "Hide timers" : "Show timers"}${icon(state.timersOpen ? "chevronUp" : "chevronDown")}</button></div>${state.timersOpen ? `<div class="live-timer-list">${liveSeats.map((seat) => `<button class="live-timer ${esc(displaySeatStatus(seat))}" data-seat="${seat.id}"><strong>${esc(seat.code)}</strong><span>${esc(statusLabel(displaySeatStatus(seat)))}</span><small data-live-seat-time="${seat.id}">${esc(timingText(seat, true))}</small></button>`).join("")}</div>` : ""}</section>`;
}

function floorTab(floor) {
  const seats = state.seats.filter((seat) => Number(seat.floor) === floor);
  const available = seats.filter((seat) => seat.status === "available").length;
  return `<button class="floor-switch ${state.selectedFloor === floor ? "active" : ""}" data-floor="${floor}" role="tab" aria-selected="${state.selectedFloor === floor}"><span>${FLOOR_PLANS[floor].name}</span><small><b>${available}</b> of ${FLOOR_PLANS[floor].capacity} available</small></button>`;
}

function seatsPage() {
  const plan = FLOOR_PLANS[state.selectedFloor];
  const seats = floorSeats();
  const deskAction = state.deskMode
    ? `<button class="secondary-button" data-action="desk-return">${icon("arrowLeft")}Back to reception desk</button>`
    : "";
  const description = state.deskMode
    ? `Assign an available position to ${esc(state.deskStudent.fullName)}. The booking starts immediately and still requires desk check-in.`
    : state.user.role === "student"
      ? "Tell the finder what you need, or pick a seat on the map. Book now, later today, or tomorrow."
      : "Select any position to see its live status, release a reservation, or take it out of service.";
  return `${header(state.deskMode ? "Reception desk booking" : "Interactive floor plan", plan.name, description, deskAction)}${state.user.role === "student" || state.deskMode ? seatFinder() : ""}<div class="map-toolbar"><div class="floor-switches" role="tablist" aria-label="Library floors">${floorTab(1)}${floorTab(2)}</div>${mapColourToggle()}${(state.mapColour || "status") === "status" ? legend() : heatLegend()}</div>${liveSeatTimers(seats)}<section class="floor-map-layout"><div class="floor-map-frame"><div class="floor-map-canvas ${plan.className}"><div class="plan-outline"></div>${plan.objects.map(floorObject).join("")}${plan.zones
    .map((definition) =>
      planZone(
        definition,
        seats.filter((seat) => seat.zone === definition.zone),
      ),
    )
    .join(
      "",
    )}<span class="floor-name-stamp">${plan.name}</span></div></div>${seatInspector()}</section>`;
}

function upcomingMessage(booking) {
  if (isAdvanceBooking(booking)) {
    const start = dateValue(booking.holdFrom).getTime();
    const opens = new Date(start - rules().arrivalWindow * 60000);
    const closes = new Date(start + (rules().arrivalWindow + rules().releaseWarning) * 60000);
    return note("calendar", `Booked for ${holdLabel(booking)}`, `<p>Check in by scanning the seat's QR code or at the reception desk between ${formatDate(opens)} and ${formatDate(closes)}. Until then the seat stays open for others.</p>`, "success");
  }
  if (isWaitingForSeat(booking))
    return note("clock", "Reserved next — the seat is still in use", `<p>The current session ends at ${formatDate(booking.holdFrom)}. Scan the seat's QR code or go to the reception desk then; your ${rules().arrivalWindow}-minute check-in window starts when the seat frees.</p>`, "warning");
  const warningAt = new Date(
    dateValue(booking.holdFrom || booking.createdAt).getTime() + rules().arrivalWindow * 60000,
  );
  const releaseAt = new Date(
    warningAt.getTime() + rules().releaseWarning * 60000,
  );
  const remaining = minutesRemaining(releaseAt);
  return note(
    "desk",
    "Scan the seat's QR code or go to the reception desk to check in",
    `<p>Your ${formatMinutes(Number(booking.requestedMinutes) || sessionLimitOf(booking))} study session has not started yet. ${remaining ? `${remaining} minute${remaining === 1 ? "" : "s"} remain before automatic release.` : "The desk will confirm whether this reservation can still be checked in."}</p><small>Arrival warning at ${formatDate(warningAt)} · release at ${formatDate(releaseAt)}</small>`,
    "warning",
  );
}

function bookingHero(current) {
  const upcoming = current.status === "upcoming";
  const meta = [...new Set([current.section, floorLabel(current.floor)])]
    .filter(Boolean)
    .map(esc)
    .join(" · ");
  const waiting = isWaitingForSeat(current);
  const advance = isAdvanceBooking(current);
  const limit = sessionLimitOf(current);
  const chosen = Number(current.requestedMinutes) || limit;
  const limitText = `${formatMinutes(chosen)} after check-in`;
  const facts = advance
    ? [
        ["Booked for", holdLabel(current)],
        ["Study session", limitText],
      ]
    : waiting
    ? [
        ["Seat frees at", formatDate(current.holdFrom)],
        ["Study session", limitText],
      ]
    : upcoming
    ? [
        ["Reserved at", formatDate(current.createdAt)],
        ["Study session", limitText],
      ]
    : [
        ["Session started", formatDate(current.sessionStart)],
        ["Session ends", formatDate(current.sessionEnd)],
      ];
  return `<section class="booking-hero"><div class="booking-hero-clock">${ringMarkup(bookingClock(current))}</div><div class="booking-hero-body"><div class="booking-hero-top"><div><p class="page-eyebrow">${advance ? "Booked ahead" : waiting ? "Reserved next · waiting for the seat" : upcoming ? "Reserved · awaiting check-in" : `Checked in · ${formatMinutes(limit)} session`}</p><h2>${esc(current.seatCode)}</h2><p class="booking-meta">${meta}</p></div><span class="status-pill ${upcoming ? "booked" : "occupied"}">${statusLabel(current.status)}</span></div><dl class="booking-facts">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>${upcoming ? upcomingMessage(current) : note("check", "Checked in by library staff", "<p>When you leave, ask reception to check you out. Your seat returns to the map automatically when the session ends.</p>", "success")}${extendPanel(current, Boolean(nextSeatBooking()))}<div class="booking-actions">${upcoming ? `<button class="secondary-button" data-action="cancel" data-id="${current.id}">Cancel reservation</button>` : `<button class="primary-button" data-view="pomodoro">${icon("timer")}Open focus timer</button>`}<button class="secondary-button" data-action="open-floor" data-id="${current.floor}">${icon("map")}View on map</button></div></div></section>`;
}

function nextSeatCard(booking) {
  return `<section class="panel next-seat"><div class="next-seat-head"><span class="seat-chip booked">${icon("seat")}</span><div><p class="page-eyebrow">Your next seat</p><h2>${esc(booking.seatCode)}</h2><p>${floorLabel(booking.floor)} · held from ${formatDate(booking.holdFrom)}</p></div><button class="text-button danger" data-action="cancel" data-id="${booking.id}">Cancel</button></div>${note("desk", "Moving seats", `<p>When your current session ends, scan the QR code on ${esc(booking.seatCode)} (or go to reception) within ${rules().arrivalWindow} minutes to check in. You can also move earlier — checking in ends your current session.</p>`)}</section>`;
}

function floorCards() {
  return `<div class="floor-cards">${[1, 2]
    .map((floor) => {
      const seats = state.seats.filter((seat) => Number(seat.floor) === floor);
      const available = seats.filter(
        (seat) => seat.status === "available",
      ).length;
      const percent = seats.length
        ? Math.round((available / seats.length) * 100)
        : 0;
      return `<button class="floor-card" data-action="open-floor" data-id="${floor}"><span class="floor-card-top"><span>${floorLabel(floor)}</span>${icon("chevron")}</span><strong>${available}<small> / ${seats.length} available</small></strong><span class="meter"><i style="width:${percent}%"></i></span><span class="floor-card-note">${percent}% of positions free right now</span></button>`;
    })
    .join("")}</div>`;
}

function studentOverview() {
  const current = activeBooking();
  const available = state.seats.filter(
    (item) => item.status === "available",
  ).length;
  const unread = state.notifications.filter((item) => !item.isRead).length;
  const hero = current
    ? bookingHero(current)
    : `<section class="panel">${emptyState("seat", "No active reservation", "Choose an available cubicle or computer station from either floor. Reserve now or book for later today or tomorrow, then check in by scanning the QR code on the seat or at the reception desk.", `<button class="primary-button" data-view="seats">${icon("map")}Browse floor plans</button>`)}</section>`;
  return `${header("Student workspace", `${greeting()}, ${esc(state.user.fullName.split(" ")[0])}`, "Your library booking and live seat availability at a glance.", `${hasBookingToScan() ? `<button class="secondary-button" data-view="scan">${icon("qr")}Scan seat QR</button>` : ""}<button class="primary-button" data-view="seats">${icon("map")}Find a seat</button>`)}${stats(
    [
      ["Available now", available, "Across both floors", "green", "seat"],
      [
        "My bookings",
        state.bookings.length,
        "All sessions",
        "blue",
        "calendar",
      ],
      ["Unread notices", unread, "From the library", "gold", "bell"],
      [
        "Current session",
        current ? statusLabel(current.status) : "None",
        current ? current.seatCode : "No current booking",
        current?.status === "upcoming" ? "red" : "orange",
        "clock",
      ],
    ],
  )}${pendingFeedbackBooking() ? feedbackCard(pendingFeedbackBooking()) : ""}${hero}${nextSeatBooking() ? nextSeatCard(nextSeatBooking()) : ""}${suggestionsCard()}${busyTimesPanel()}<div class="section-title"><h2>Seat availability</h2><p>Open a floor to see its live map.</p></div>${floorCards()}`;
}

function bookingPage() {
  const rows = state.bookings
    .map((item) => {
      const timing = ["upcoming", "active"].includes(item.status)
        ? bookingTimeText(item)
        : formatDate(item.sessionStart);
      return `<div><span class="cell-seat"><span class="seat-chip ${item.status === "active" ? "occupied" : item.status === "upcoming" ? "booked" : "muted"}">${icon("seat")}</span><span><strong>${esc(item.seatCode)}</strong><small>${floorLabel(item.floor)}</small></span></span><span ${["upcoming", "active"].includes(item.status) ? `data-booking-time="${item.id}"` : ""}>${esc(timing)}</span><span><span class="status-pill ${esc(item.status)}">${statusLabel(item.status)}</span></span><span>${item.status === "upcoming" ? `<button class="text-button danger" data-action="cancel" data-id="${item.id}">Cancel</button>` : item.status === "active" ? '<span class="muted-text">Checked in at desk</span>' : item.status === "completed" && !item.hasFeedback ? `<button class="text-button" data-action="feedback-open" data-id="${item.id}">Rate this seat</button>` : item.status === "completed" ? '<span class="muted-text">Rated — thank you</span>' : '<span class="muted-text">—</span>'}</span></div>`;
    })
    .join("");
  return `${header("My bookings", "Booking history", "Every reservation you have made. Check in and out by scanning the QR code on your seat, or at the reception desk.", `${hasBookingToScan() ? `<button class="secondary-button" data-view="scan">${icon("qr")}Scan seat QR</button>` : ""}<button class="primary-button" data-view="seats">${icon("map")}Find a seat</button>`)}${state.feedbackFor && state.bookings.some((item) => item.id === state.feedbackFor) ? feedbackCard(state.bookings.find((item) => item.id === state.feedbackFor)) : ""}<section class="panel table-panel">${rows ? `<div class="wide-table"><div class="table-head"><span>Seat</span><span>Time</span><span>Status</span><span>Action</span></div>${rows}</div>` : emptyState("calendar", "No bookings yet", "Reserve a seat from the floor plans and it will appear here.", `<button class="primary-button" data-view="seats">${icon("map")}Browse floor plans</button>`)}</section>`;
}

function notificationsPage() {
  const unread = state.notifications.filter((item) => !item.isRead).length;
  return `${header("Notifications", "Library updates", unread ? `You have ${unread} unread ${unread === 1 ? "notice" : "notices"}. Reservation confirmations, desk warnings, and releases appear here.` : "Reservation confirmations, desk warnings, and releases appear here.", unread ? `<button class="secondary-button" data-action="read-all">${icon("check")}Mark all as read</button>` : "")}<section class="panel notifications-page">${state.notifications.length ? `<div class="notification-list">${state.notifications.map((item) => `<article class="notification ${item.isRead ? "" : "unread"}"><div class="notification-symbol ${esc(item.type)}">${icon(NOTICE_ICONS[item.type] || "bell")}</div><div class="notification-body"><div class="notification-title"><strong>${statusLabel(item.type)}</strong><time>${formatDate(item.createdAt)}</time></div><p>${esc(item.message)}</p></div>${item.isRead ? "" : `<button class="text-button mark-read" data-action="read" data-id="${item.id}">Mark as read</button>`}</article>`).join("")}</div>` : emptyState("bell", "You are all caught up", "New reservation confirmations and desk alerts will show up here.")}</section>`;
}

function deskPage() {
  const selected = state.deskStudent;
  const booking = state.deskBooking;
  const bookingTiming =
    booking?.status === "upcoming"
      ? isWaitingForSeat(booking)
        ? `Reserved next · seat frees ${formatDate(booking.holdFrom)}`
        : `Reserved ${formatDate(booking.createdAt)}`
      : booking
        ? `Session ends ${formatDate(booking.sessionEnd)}`
        : "";
  const bookingState = !booking
    ? `<div class="desk-booking-state empty"><span class="seat-chip muted">${icon("seat")}</span><div><strong>No active reservation</strong><span>Choose an available cubicle or computer station from the live map.</span></div></div><div class="desk-actions"><button class="primary-button large" data-action="desk-choose-seat">${icon("map")}Choose a seat</button></div>`
    : `<div class="desk-booking-state ${booking.status === "upcoming" ? "booked" : "occupied"}"><span class="seat-chip ${booking.status === "upcoming" ? "booked" : "occupied"}">${icon("seat")}</span><div><strong>${esc(booking.seatCode)}</strong><span>${statusLabel(booking.status)} · ${floorLabel(booking.floor)}</span><small>${esc(bookingTiming)}</small><small class="live" data-live-seat-time="${booking.seatId}"></small></div></div><div class="desk-actions">${booking.status === "upcoming" ? `<button class="primary-button large" data-action="desk-checkin" data-id="${booking.id}">${icon("check")}Check in at desk</button><button class="secondary-button large" data-action="release-seat" data-id="${booking.seatId}">Cancel reservation</button>` : `<button class="primary-button large" data-action="desk-checkout" data-id="${booking.id}">${icon("logout")}Check out at desk</button>`}</div>${extendPanel(booking, Boolean(state.deskNextBooking))}${state.deskNextBooking ? `<div class="desk-next-seat"><span class="seat-chip booked">${icon("seat")}</span><div><strong>Next seat: ${esc(state.deskNextBooking.seatCode)}</strong><small>Held from ${formatDate(state.deskNextBooking.holdFrom)} · checking in ends the current session</small></div><button class="primary-button" data-action="desk-checkin" data-id="${state.deskNextBooking.id}">${icon("check")}Check in to ${esc(state.deskNextBooking.seatCode)}</button></div>` : ""}`;
  const selectedMarkup = !selected
    ? `<div class="panel desk-empty">${emptyState("desk", "Find a student to begin", "Search by registration number, full name, or MUBAS email. This supports students who do not have a phone.")}</div>`
    : `<article class="panel desk-card"><div class="desk-card-heading"><span class="user-avatar large">${esc(initials(selected.fullName))}</span><div><p class="page-eyebrow">Student selected</p><h2>${esc(selected.fullName)}</h2><p>${esc(selected.registrationNumber || "No registration number")} · ${esc(selected.email)}</p></div><div class="desk-card-tools"><button class="secondary-button small" data-action="message-user" data-id="${selected.id}" data-name="${esc(selected.fullName)}" data-detail="${esc(selected.registrationNumber || selected.email)}">${icon("message")}Message</button><button class="text-button" data-action="clear-desk-student">Change</button></div></div>${bookingState}</article>`;
  return `${header("Reception desk", "Assist a student", "Book a seat for a student without a device, then complete their arrival and departure at the desk.")}${stats(
    [
      [
        "Available now",
        state.seats.filter((item) => item.status === "available").length,
        "Across both floors",
        "green",
        "seat",
      ],
      [
        "Reserved",
        state.seats.filter((item) => item.status === "booked").length,
        "Awaiting desk check-in",
        "red",
        "calendar",
      ],
      [
        "Checked in",
        state.seats.filter((item) => ["occupied", "almostfree"].includes(item.status)).length,
        "Currently studying",
        "orange",
        "users",
      ],
      [
        "Arrival hold",
        `${rules().arrivalWindow} + ${rules().releaseWarning} min`,
        "Arrival window, then final warning",
        "blue",
        "clock",
      ],
    ],
  )}<section class="desk-layout"><div class="panel desk-search-panel"><h2>Find student</h2><p class="subheading">Registration number, name, or email.</p><form id="desk-search-form" class="desk-search"><span class="search-field">${icon("search")}<input name="query" minlength="2" required placeholder="e.g. BIT/22/SS/001 or Chikondi" autocomplete="off" /></span><button class="primary-button" type="submit">Search</button></form><div class="student-results">${state.deskStudents.map((student) => `<button class="student-result ${selected?.id === student.id ? "selected" : ""}" data-action="select-desk-student" data-id="${student.id}"><span class="user-avatar small">${esc(initials(student.fullName))}</span><span><strong>${esc(student.fullName)}</strong><small>${esc(student.registrationNumber || "No registration number")} · ${esc(student.email)}</small></span>${icon("chevron")}</button>`).join("") || '<p class="empty-result">Search results will appear here.</p>'}</div></div><div>${selectedMarkup}</div></section>`;
}

// What each camera check means for the librarian.
const CAMERA_CHECKS = {
  checked_in_present: { title: "Student at their seat", tone: "confirmed" },
  available_empty: { title: "Free and empty", tone: "confirmed" },
  reserved_waiting: { title: "Reserved, waiting for arrival", tone: "confirmed" },
  out_of_service_empty: { title: "Out of service and empty", tone: "confirmed" },
  checked_in_away: { title: "Student briefly away", tone: "away" },
  checked_in_absent: { title: "Checked in, but nobody at the seat", tone: "alert", action: "The away time is up, so the session ends automatically within a minute and the seat is freed. You can restore it from the dashboard if the student is still there." },
  unbooked_occupied: { title: "Someone is sitting without a booking", tone: "alert", action: "Nobody has booked or checked in to this seat. Please go and check who it is." },
  reserved_occupied: { title: "Someone is at a reserved seat that isn’t checked in", tone: "alert", action: "The student may have sat down before checking in, or it may be someone else. Please check at the seat." },
  out_of_service_occupied: { title: "Someone is using an out-of-service seat", tone: "alert", action: "This seat is marked out of service. Please check it." },
  camera_offline: { title: "Camera offline", tone: "offline" },
};

const formatDuration = (seconds) => {
  const minutes = Math.max(0, Math.floor(Number(seconds) / 60));
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

function verificationAlertCard(seat, absenceMinutes) {
  const info = CAMERA_CHECKS[seat.check];
  const who = seat.studentName ? `<span class="verify-who">${icon("user")}${esc(seat.studentName)}${seat.registrationNumber ? ` · ${esc(seat.registrationNumber)}` : ""}</span>` : "";
  const duration = seat.check === "checked_in_absent" ? `Empty for ${formatDuration(seat.seconds)} (allowed ${seat.allowanceMinutes || absenceMinutes} min)` : `Seen for ${formatDuration(seat.seconds)}`;
  return `<article class="verify-alert"><span class="seat-chip alert">${esc(seat.seatCode.split("-")[1])}</span><div class="verify-alert-body"><strong>${esc(seat.seatCode)} · ${info.title}</strong><p>${info.action}</p><div class="verify-meta">${who}<span>${icon("clock")}${duration}</span><span>${icon("camera")}${esc(seat.cameraName)}</span></div></div><button class="secondary-button small" data-action="open-seat" data-id="${seat.seatId}">${icon("map")}Show on map</button></article>`;
}

function camerasPage() {
  const verification = state.verification || { seats: [], summary: { covered: 0, confirmed: 0, alerts: 0, away: 0, offline: 0 }, absenceMinutes: 10 };
  const { seats, summary, absenceMinutes } = verification;
  const alerts = seats.filter((seat) => seat.result === "alert").sort((a, b) => b.seconds - a.seconds);
  const others = seats.filter((seat) => seat.result !== "alert");
  const notCovered = Math.max(0, state.seats.length - summary.covered);
  const alertSection = !seats.length
    ? `<section class="panel">${emptyState("camera", "No cameras reporting yet", "Start the camera station on a computer with cameras connected, and mark the seats each camera can see. Each seat is then checked against its booking.", `<button class="primary-button" data-view="station">${icon("camera")}Open camera station</button>`)}</section>`
    : `<section class="panel verify-panel"><div class="panel-head"><div><h2>${alerts.length ? `${alerts.length} ${alerts.length === 1 ? "seat needs" : "seats need"} checking` : "Everything matches"}</h2><p>Seats where the camera and the bookings disagree.</p></div></div>${alerts.length ? `<div class="verify-alerts">${alerts.map((seat) => verificationAlertCard(seat, absenceMinutes)).join("")}</div>` : `<div class="empty-inline">${icon("check")}<p>Every seat the cameras can see matches its booking.</p></div>`}</section>`;
  const confirmedList = others.length
    ? `<section class="panel table-panel"><div class="panel-head"><div><h2>All covered seats</h2><p>Updated every few seconds while a camera is running.</p></div></div><div class="wide-table"><div class="table-head"><span>Seat</span><span>Camera check</span><span>Booked student</span><span>Camera</span></div>${others.map((seat) => `<div><span><strong>${esc(seat.seatCode)}</strong><small>${floorLabel(seat.floor)}</small></span><span><span class="verify-pill ${CAMERA_CHECKS[seat.check].tone}">${CAMERA_CHECKS[seat.check].title}${seat.check === "checked_in_away" ? ` · ${formatDuration(seat.seconds)}` : ""}</span></span><span>${seat.studentName ? esc(seat.studentName) : '<span class="muted-text">—</span>'}</span><span>${esc(seat.cameraName)}<small>${seat.result === "offline" ? `Last report ${formatDate(seat.lastSeen)}` : ""}</small></span></div>`).join("")}</div></section>`
    : "";
  return `${header("Camera checks", "Seat verification", `Cameras confirm that checked-in students are at their seats and that free seats are really free. They never change bookings or seat status — anything that doesn’t match is listed here for you to check.`, `<button class="primary-button" data-view="station">${icon("camera")}${stationRunning() ? "Cameras running · open" : "Open camera station"}</button><button class="secondary-button" data-view="seats">${icon("map")}Open floor plans</button>`)}${stats([
    ["Confirmed", summary.confirmed, "Camera matches the booking", "green", "check"],
    ["Need checking", summary.alerts, "Camera and booking disagree", "red", "alert"],
    ["Briefly away", summary.away, `Allowed ${verification.awayRule ? `${verification.awayRule.quiet}/${verification.awayRule.some}/${verification.awayRule.busy}` : absenceMinutes} min (0 / 1-2 / 3+ waiting)`, "gold", "clock"],
    ["Not covered", notCovered + summary.offline, `${summary.offline} offline · ${notCovered} without a camera`, "blue", "camera"],
  ])}${alertSection}${confirmedList}`;
}

function occupancyPanel() {
  const rows = [1, 2]
    .map((floor) => {
      const seats = state.seats.filter((seat) => Number(seat.floor) === floor);
      const parts = [
        "available",
        "booked",
        "occupied",
        "almostfree",
        "out_of_service",
      ].map((status) => [
        status,
        seats.filter((seat) => displaySeatStatus(seat) === status).length,
      ]);
      const total = seats.length || 1;
      return `<div class="occupancy-row"><div class="occupancy-label"><strong>${floorLabel(floor)}</strong><span>${seats.length} positions</span></div><div class="occupancy-bar">${parts
        .filter(([, count]) => count)
        .map(
          ([status, count]) =>
            `<i class="${status}" style="width:${(count / total) * 100}%" title="${statusLabel(status)}: ${count}"></i>`,
        )
        .join(
          "",
        )}</div><div class="occupancy-counts">${parts.map(([status, count]) => `<span title="${statusLabel(status)}"><i class="${status}"></i>${count}</span>`).join("")}</div></div>`;
    })
    .join("");
  return `<section class="panel occupancy-panel"><div class="panel-head"><div><h2>Occupancy by floor</h2><p>Live seat states across the library.</p></div></div>${rows}${legend()}</section>`;
}

function attentionPanel() {
  const items = state.seats
    .map((seat) => ({
      seat,
      timing: seatTiming(seat),
      status: displaySeatStatus(seat),
    }))
    .filter(
      ({ timing, status }) =>
        timing && (timing.type !== "session" || status === "almostfree"),
    )
    .sort((a, b) => a.timing.seconds - b.timing.seconds)
    .slice(0, 7);
  const cameraAlerts = (state.verification?.seats || []).filter((seat) => seat.result === "alert");
  // Items with a student open the reception desk with that student selected; others open the relevant page.
  const studentSeat = (seatId) => state.seats.find((item) => Number(item.id) === Number(seatId) && item.bookingStudentId);
  const deskTarget = (seatId) => (studentSeat(seatId) ? `data-action="desk-student" data-id="${seatId}"` : "");
  const firstStudent = items.find(({ seat }) => studentSeat(seat.id));
  const restoreItems = (state.verification?.autoCheckouts || []).filter((item) => item.secondsToRestore > 0).map((item) => `<li class="attention-restore"><span class="seat-chip release">${esc(item.seatCode.split("-")[1])}</span><span><strong>${esc(item.seatCode)} · Ended: away from seat · ${esc(item.studentName)}</strong><small>Restore within ${Math.ceil(item.secondsToRestore / 60)} min if this was a mistake</small></span><button class="secondary-button small" data-action="restore-session" data-id="${item.bookingId}">Restore</button></li>`).join("");
  const cameraItems = cameraAlerts.map((seat) => `<li><button class="attention-item" ${deskTarget(seat.seatId) || 'data-view="cameras"'}><span class="seat-chip alert">${esc(seat.seatCode.split("-")[1])}</span><span><strong>${esc(seat.seatCode)} · Camera check${seat.studentName ? ` · ${esc(seat.studentName)}` : ""}</strong><small>${esc(CAMERA_CHECKS[seat.check].title)}</small></span>${icon("chevron")}</button></li>`).join("");
  return `<section class="panel attention-panel"><div class="panel-head"><div><h2>Needs attention</h2><p>Camera checks, arrivals due, and sessions ending soon.</p></div><button class="text-button" ${firstStudent ? `data-action="desk-student" data-id="${firstStudent.seat.id}"` : 'data-view="desk"'}>Open desk</button></div>${items.length || cameraAlerts.length || restoreItems ? `<ul class="attention-list">${restoreItems}${cameraItems}${items.map(({ seat, status, timing }) => `<li><button class="attention-item" ${deskTarget(seat.id) || `data-action="open-seat" data-id="${seat.id}"`}><span class="seat-chip ${esc(status)}">${esc(seat.code.split("-")[1])}</span><span><strong>${esc(seat.code)} · ${esc(timing.type === "release" ? "Final warning" : statusLabel(status))}${seat.bookingStudentName ? ` · ${esc(seat.bookingStudentName)}` : ""}</strong><small data-live-seat-time="${seat.id}">${esc(timingText(seat, true))}</small></span>${icon("chevron")}</button></li>`).join("")}</ul>` : `<div class="empty-inline">${icon("check")}<p>Nothing needs action right now.</p></div>`}</section>`;
}

function staffOverview() {
  const available = state.seats.filter(
    (item) => item.status === "available",
  ).length;
  return `${header("Library operations", "Live occupancy", "Watch live seat use, help students at the reception desk, and act on camera alerts.", `<button class="primary-button" data-view="desk">${icon("desk")}Open reception desk</button>`)}${stats(
    [
      [
        "Library capacity",
        state.seats.length,
        "Ground and first floors",
        "blue",
        "grid",
      ],
      ["Available", available, "Ready to book", "green", "seat"],
      [
        "Occupied",
        state.seats.filter((item) => ["occupied", "almostfree"].includes(item.status)).length,
        "Checked in",
        "orange",
        "users",
      ],
      [
        "Awaiting check-in",
        state.seats.filter((item) => item.status === "booked").length,
        "Reserved now",
        "red",
        "clock",
      ],
    ],
  )}<div class="overview-grid">${occupancyPanel()}${attentionPanel()}</div>`;
}
function adminOverview() {
  const report = state.reports?.summary || {};
  return `${header("System administration", "Library at a glance", "Manage accounts, desk operations, reports, booking policy, and the floor plans.", `<button class="primary-button" data-view="desk">${icon("desk")}Open reception desk</button>`)}${stats(
    [
      ["Users", state.users.length, "Registered accounts", "blue", "users"],
      [
        "Bookings",
        report.totalBookings || 0,
        "All sessions",
        "green",
        "calendar",
      ],
      [
        "Completed",
        report.completedBookings || 0,
        "Successful sessions",
        "gold",
        "check",
      ],
      ["No-shows", report.noShows || 0, "Released automatically", "red", "x"],
    ],
  )}<div class="overview-grid">${occupancyPanel()}${attentionPanel()}</div>`;
}

const USER_ROLES = { Student: "Student", Staff: "Librarian", Admin: "Super Admin" };
function userMatches(user) {
  const text = `${user.fullName} ${user.email} ${user.studentId || ""}`.toLowerCase();
  const status = user.isActive ? "active" : "inactive";
  return (!state.userSearch || text.includes(state.userSearch.toLowerCase())) && (!state.userRole || user.role === state.userRole || status === state.userRole);
}
function userRow(user) {
  const self = Number(user.id) === Number(state.user.id);
  const editing = Number(state.userEdit) === Number(user.id);
  const resetting = Number(state.userPassword) === Number(user.id);
  const roleOptions = Object.entries(USER_ROLES).map(([value, label]) => `<option value="${value}" ${user.role === value ? "selected" : ""}>${label}</option>`).join("");
  const editor = editing
    ? `<form class="user-editor settings-form" data-user-form="edit" data-id="${user.id}"><label>Full name<input name="fullName" value="${esc(user.fullName)}" required /></label><label>Email<input name="email" type="email" value="${esc(user.email)}" required /></label><label>Registration number <small>(students)</small><input name="studentId" value="${esc(user.studentId || "")}" /></label><label>Role<select name="role" ${self ? "disabled" : ""}>${roleOptions}</select></label><div class="user-editor-actions"><button class="primary-button" type="submit">${icon("check")}Save changes</button><button class="text-button" type="button" data-action="user-close">Cancel</button></div></form>`
    : resetting
      ? `<form class="user-editor settings-form" data-user-form="password" data-id="${user.id}"><label>New password for ${esc(user.fullName)} <small>At least 8 characters. Tell them in person; they can change it from their profile.</small><input name="password" type="password" minlength="8" autocomplete="new-password" required /></label><div class="user-editor-actions"><button class="primary-button" type="submit">${icon("check")}Set password</button><button class="text-button" type="button" data-action="user-close">Cancel</button></div></form>`
      : "";
  const actions = `<span class="user-actions" data-id="${user.id}"><button class="text-button" data-action="user-edit">Edit</button><button class="text-button" data-action="user-password">Reset password</button>${self ? "" : `<button class="text-button" data-action="${user.isActive ? "user-deactivate" : "user-reactivate"}">${user.isActive ? "Deactivate" : "Reactivate"}</button><button class="text-button danger" data-action="user-delete">Delete</button>`}</span>`;
  return `<div class="user-row" data-user-row="${user.id}" ${userMatches(user) ? "" : "hidden"}><span class="cell-seat"><span class="user-avatar small">${esc(initials(user.fullName))}</span><span><strong>${esc(user.fullName)}${self ? " <small>(you)</small>" : ""}</strong><small>${esc(user.email)}${user.studentId ? ` · ${esc(user.studentId)}` : ""}</small></span></span><span>${esc(USER_ROLES[user.role] || user.role)}</span><span><span class="status-pill ${user.isActive ? "available" : "out_of_service"}">${user.isActive ? "Active" : "Inactive"}</span></span>${actions}${editor}</div>`;
}
function usersPage() {
  const shown = state.users.filter(userMatches).length;
  const filters = [["", "Everyone"], ["Student", "Students"], ["Staff", "Librarians"], ["Admin", "Super Admins"], ["inactive", "Deactivated"]].map(([value, label]) => `<option value="${value}" ${(state.userRole || "") === value ? "selected" : ""}>${label}</option>`).join("");
  return `${header("User management", "Library accounts", "Create staff accounts, correct details, reset passwords, and deactivate or delete accounts. Students register themselves from the sign-in page.")}<section class="users-layout"><section class="panel"><div class="panel-head"><div><h2>New staff account</h2><p>The new user can change their password after signing in.</p></div></div><form id="user-form" class="settings-form"><label>Full name<input name="fullName" required /></label><label>Email<input name="email" type="email" required /></label><label>Password<input name="password" type="password" minlength="8" required /></label><label>Role<select name="role"><option value="Staff">Librarian</option><option value="Admin">Super Admin</option></select></label><button class="primary-button" type="submit">${icon("check")}Create account</button></form></section><section class="panel table-panel"><div class="panel-head"><div><h2>All accounts</h2><p id="user-count">${shown} of ${state.users.length} ${state.users.length === 1 ? "user" : "users"}</p></div></div><div class="user-filters"><input id="user-search" type="search" placeholder="Search name, email or registration number" value="${esc(state.userSearch || "")}" /><select id="user-role-filter">${filters}</select></div><div class="wide-table users-table"><div class="table-head"><span>User</span><span>Role</span><span>Status</span><span>Actions</span></div>${state.users.map(userRow).join("")}</div></section></section>`;
}
// Survey answers: % of students who like to study at each hour of opening time.
function surveyFieldset(settings) {
  let survey = {};
  try { survey = JSON.parse(settings.survey_busy_hours || "{}"); } catch {}
  const open = Number(String(settings.library_open || "07:00").slice(0, 2));
  const closeHour = Number(String(settings.library_close || "22:00").slice(0, 2));
  const close = closeHour <= open ? 24 : closeHour;
  const hours = Array.from({ length: Math.max(0, close - open) }, (_, index) => open + index);
  return `<fieldset class="survey-fieldset"><legend>Busy hours from the student survey</legend><p class="fieldset-help">Percentage of surveyed students who said they usually visit the library at each hour (survey of 40 students: morning 53%, afternoon 40%, evening 25%). Students see these as busy times until the library has a week of real bookings; after that real use takes over. Seat limits are not based on the survey: every seat gets the longest session until real bookings exist.</p><div class="survey-hours">${hours.map((hour) => `<label><span>${String(hour).padStart(2, "0")}:00</span><input name="survey_h_${hour}" type="number" min="0" max="100" value="${esc(survey[hour] ?? 0)}" /></label>`).join("")}</div></fieldset>`;
}

function settingsPage() {
  const settings = state.settings || {};
  return `${header("System settings", "Booking rules", "These live settings apply to every new reservation.")}<section class="panel"><form id="settings-form" class="settings-form"><fieldset><legend>Session timing</legend><label><span>Arrival window <small>(minutes)</small></span><input name="arrival_window_minutes" type="number" min="1" value="${esc(settings.arrival_window_minutes || 15)}" required /></label><label><span>Final release warning <small>(minutes)</small></span><input name="release_warning_minutes" type="number" min="1" value="${esc(settings.release_warning_minutes || 5)}" required /></label><label><span>Shortest session <small>(minutes, for the most wanted seats)</small></span><input name="session_min_minutes" type="number" min="30" step="15" value="${esc(settings.session_min_minutes || 60)}" required /></label><label><span>Longest session <small>(minutes, for the least wanted seats)</small></span><input name="session_max_minutes" type="number" min="60" step="15" value="${esc(settings.session_max_minutes || 240)}" required /></label></fieldset><fieldset><legend>Almost free and extra time</legend><label><span>Reserve-next window <small>(last minutes of a session)</small></span><input name="session_warning_minutes" type="number" min="1" value="${esc(settings.session_warning_minutes || 15)}" required /></label><label><span>Add-time window <small>(last minutes of a session)</small></span><input name="extension_window_minutes" type="number" min="1" value="${esc(settings.extension_window_minutes || 10)}" required /></label></fieldset><fieldset><legend>Away from seat (camera sees nobody)</legend><p class="fieldset-help">The student is warned at half the time; when it runs out the session ends and the seat is freed. Reception can restore it for 30 minutes.</p><label><span>Nobody else wants the seat <small>(minutes)</small></span><input name="away_minutes_quiet" type="number" min="1" value="${esc(settings.away_minutes_quiet || 20)}" required /></label><label><span>1–2 people want it <small>(minutes)</small></span><input name="away_minutes_some" type="number" min="1" value="${esc(settings.away_minutes_some || 15)}" required /></label><label><span>3 or more want it <small>(minutes)</small></span><input name="away_minutes_busy" type="number" min="1" value="${esc(settings.away_minutes_busy || 10)}" required /></label></fieldset><fieldset><legend>QR check-in at the seat</legend><p class="fieldset-help">For seats without a camera, the student's phone must be on one of these networks. Use address beginnings (10.20.) or ranges (192.168.1.0/24), separated by commas. Leave empty to allow any network.</p><label class="wide-field"><span>Library Wi-Fi networks</span><input name="library_networks" value="${esc(settings.library_networks || "")}" placeholder="e.g. 10.20., 192.168.1.0/24" /></label></fieldset>${surveyFieldset(settings)}<fieldset><legend>Library hours</legend><label>Opens <small>(Monday–Saturday)</small><input name="library_open" type="time" value="${esc(settings.library_open)}" required /></label><label>Opens on Sunday<input name="library_open_sunday" type="time" value="${esc(settings.library_open_sunday || "13:00")}" required /></label><label>Closes<input name="library_close" type="time" value="${esc(settings.library_close)}" required /></label></fieldset><button class="primary-button" type="submit">${icon("check")}Save settings</button></form></section>`;
}

function profilePage() {
  const pomodoro =
    state.user.role === "student"
      ? `<section class="panel profile-panel"><div><p class="page-eyebrow">Study tools</p><h2>Pomodoro preference</h2><p class="subheading">Choose whether the focus timer is available during an active study session. Alerts appear in the app when it is time to take a break or return to study.</p></div><form id="preferences-form" class="settings-form compact-form"><label class="toggle-row"><input name="pomodoroEnabled" type="checkbox" ${state.preferences.pomodoroEnabled ? "checked" : ""} /><span>Enable Pomodoro focus timer</span></label><label><span>Focus interval <small>(minutes)</small></span><input name="focusMinutes" type="number" min="5" max="90" value="${esc(state.preferences.focusMinutes)}" required /></label><label><span>Break interval <small>(minutes)</small></span><input name="breakMinutes" type="number" min="1" max="30" value="${esc(state.preferences.breakMinutes)}" required /></label><button class="primary-button" type="submit">Save focus preference</button></form></section>`
      : "";
  return `${header("My profile", "Account settings", "Update your personal details and password.")}<section class="profile-layout"><section class="panel profile-panel"><div class="profile-identity"><span class="user-avatar large">${esc(initials(state.user.fullName))}</span><div><h2>${esc(state.user.fullName)}</h2><p>${esc(ROLE_LABELS[state.user.role] || state.user.role)} · ${esc(state.user.registrationNumber || state.user.studentId || "MUBAS Library")}</p></div></div><form id="profile-form" class="settings-form compact-form"><label>Full name<input name="fullName" value="${esc(state.user.fullName)}" required /></label><label>Email<input name="email" type="email" value="${esc(state.user.email)}" required /></label><label>New password <small>Leave empty to keep the current password.</small><input name="password" type="password" minlength="8" autocomplete="new-password" /></label><button class="primary-button" type="submit">Save profile</button></form></section>${pomodoro}</section>`;
}

function pomodoroPage() {
  const booking = activeBooking();
  const enabled = state.preferences.pomodoroEnabled;
  const canStart = enabled && booking?.status === "active";
  const seconds =
    state.pomodoro.secondsRemaining ??
    Number(state.preferences.focusMinutes) * 60;
  const status = !enabled
    ? `<p>Pomodoro is currently off. Enable it from your profile to use the timer.</p><button class="secondary-button" data-view="profile">${icon("user")}Open profile</button>${booking?.status === "active" ? focusSeatInfo(booking) : ""}`
    : !booking
      ? `<p>Reserve a seat and have reception check you in before starting a focus session.</p><button class="secondary-button" data-view="seats">${icon("map")}Open floor plans</button>`
      : booking.status !== "active"
        ? "<p>Your reservation is waiting for reception check-in. The timer becomes available once staff confirm your arrival.</p>"
        : `<p>You are checked in at <strong>${esc(booking.seatCode)}</strong>. Keep the timer running while you study.</p>${focusSeatInfo(booking)}`;
  return `${header("Focus timer", "Pomodoro study session", "Use focused study intervals while you are checked in. The timer is optional and gives in-app alerts at each transition.")}<section class="pomodoro-layout"><article class="panel pomodoro-card"><p class="pomodoro-phase" id="pomodoro-phase">${state.pomodoro.phase === "focus" ? "Focus session" : "Break time"}</p><strong id="pomodoro-time" class="pomodoro-time">${formatTimer(seconds)}</strong><p>${state.pomodoro.phase === "focus" ? `${state.preferences.focusMinutes}-minute focus interval` : `${state.preferences.breakMinutes}-minute break interval`}</p><div class="pomodoro-actions"><button class="primary-button gold large" data-action="pomodoro-toggle" ${canStart ? "" : "disabled"}>${state.pomodoro.running ? "Pause timer" : "Start timer"}</button><button class="secondary-button large" data-action="pomodoro-reset">Reset</button><button class="text-button" data-action="pomodoro-skip">Skip interval</button></div></article><aside class="panel focus-status"><div class="empty-icon">${icon("timer")}</div><h2>Study status</h2>${status}</aside></section>`;
}

function render() {
  if (!state.user) stopStation();
  if (!state.user) return authPage();
  let page;
  if (state.user.role === "student")
    page = (
      {
        seats: seatsPage,
        booking: bookingPage,
        pomodoro: pomodoroPage,
        messages: messagesPage,
        scan: scanPage,
        notifications: notificationsPage,
        profile: profilePage,
      }[state.view] || studentOverview
    )();
  else if (state.user.role === "librarian")
    page = (
      {
        desk: deskPage,
        seats: seatsPage,
        cameras: camerasPage,
        station: stationPage,
        reports: reportsPage,
        messages: messagesPage,
        notifications: notificationsPage,
        profile: profilePage,
      }[state.view] || staffOverview
    )();
  else
    page = (
      {
        desk: deskPage,
        seats: seatsPage,
        cameras: camerasPage,
        station: stationPage,
        users: usersPage,
        reports: reportsPage,
        qr: qrPage,
        messages: messagesPage,
        settings: settingsPage,
        notifications: notificationsPage,
        profile: profilePage,
      }[state.view] || adminOverview
    )();
  shell(page);
  placeStationVideo();
  if (state.view === "pomodoro") updateTimerDisplay();
  if (state.view === "desk" && !state.deskStudent && window.innerWidth > 820)
    document.querySelector("#desk-search-form input")?.focus();
  updateSeatTimers();
  if (state.view === "messages") scrollMessages();
  mountSeatScanner();
}

async function refresh(view = state.view) {
  state.view = view;
  await loadData();
  if (view === "messages") {
    if (state.user.role === "student") await openStudentThread();
    else if (state.thread) await openThread(state.thread.thread.id);
  }
  if (view === "qr") await loadQrSheet();
  render();
}

async function loadDeskBooking() {
  const result = state.deskStudent
    ? await api(`/admin/students/${state.deskStudent.id}/booking`)
    : { booking: null, nextBooking: null };
  state.deskBooking = result.booking;
  state.deskNextBooking = result.nextBooking || null;
}

async function selectDeskStudent(id) {
  state.deskStudent =
    state.deskStudents.find((student) => Number(student.id) === Number(id)) ||
    null;
  await loadDeskBooking();
  state.deskMode = false;
  render();
}

async function runAction(action, id) {
  if (action === "cancel") await api(`/bookings/${id}`, { method: "DELETE" });
  if (action === "read")
    await api(`/notifications/${id}/read`, { method: "PATCH" });
  if (action === "read-all")
    await api("/notifications/read-all", { method: "PATCH" });
  if (action === "release-seat")
    await api(`/admin/seats/${id}/release`, { method: "POST" });
  if (action === "disable-seat")
    await api(`/admin/seats/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: "out_of_service" }),
    });
  if (action === "enable-seat")
    await api(`/admin/seats/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: "available" }),
    });
  if (action === "desk-checkin")
    await api(`/bookings/${id}/checkin`, { method: "POST" });
  if (action === "desk-checkout")
    await api(`/bookings/${id}/checkout`, { method: "POST" });
  if (action === "restore-session")
    await api(`/admin/bookings/${id}/restore`, { method: "POST" });
}

document.addEventListener("click", async (event) => {
  const view = event.target.closest("[data-view]")?.dataset.view;
  const floor = event.target.closest("[data-floor]")?.dataset.floor;
  const seat = event.target.closest("[data-seat]");
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (view) {
    state.deskMode = false;
    state.menuOpen = false;
    if (view === "scan") state.scan = null;
    try {
      await refresh(view);
    } catch (error) {
      toast(error.message, "info");
    }
    return;
  }
  if (floor) {
    state.selectedFloor = Number(floor);
    state.selectedSeat = null;
    render();
    return;
  }
  if (seat) {
    state.selectedSeat = Number(seat.dataset.seat);
    render();
    return;
  }
  if (!action) return;
  if (action === "extend-session") {
    const button = event.target.closest("[data-id]");
    try {
      const result = await api(`/bookings/${button.dataset.id}/extend`, {
        method: "POST",
        body: JSON.stringify({ minutes: Number(button.dataset.minutes) }),
      });
      toast(result.message);
      if (state.deskStudent)
        await loadDeskBooking();
      await refresh();
    } catch (error) {
      toast(error.message, "info");
    }
    return;
  }
  if (await handlePlannerAction(action, event)) return;
  if (action.startsWith("station-")) {
    await handleStationAction(action, event);
    return;
  }
  if (action === "toggle-timers") {
    state.timersOpen = !state.timersOpen;
    render();
    return;
  }
  if (action?.startsWith("user-")) {
    const id = event.target.closest("[data-id]")?.dataset.id;
    const user = state.users.find((item) => Number(item.id) === Number(id));
    if (action === "user-close") { state.userEdit = null; state.userPassword = null; render(); return; }
    if (action === "user-edit") { state.userEdit = id; state.userPassword = null; render(); return; }
    if (action === "user-password") { state.userPassword = id; state.userEdit = null; render(); return; }
    if (!user) return;
    const prompts = {
      "user-deactivate": `Deactivate ${user.fullName}? They will not be able to sign in, and any current or upcoming bookings will be cancelled.`,
      "user-delete": `Delete ${user.fullName}? Their personal details are removed for good. If they have booking history it is kept anonymously for reports.`,
    };
    if (prompts[action] && !window.confirm(prompts[action])) return;
    try {
      const result = action === "user-delete"
        ? await api(`/admin/users/${id}`, { method: "DELETE" })
        : await api(`/admin/users/${id}/status`, { method: "PATCH", body: JSON.stringify({ isActive: action === "user-reactivate" }) });
      toast(result.message);
      await refresh("users");
    } catch (error) {
      toast(error.message, "info");
    }
    return;
  }
  if (action === "desk-student") {
    // Open the reception desk with this seat's student selected and their booking loaded.
    const seat = state.seats.find((item) => Number(item.id) === Number(event.target.closest("[data-id]").dataset.id));
    if (!seat?.bookingStudentId) return;
    const student = { id: seat.bookingStudentId, fullName: seat.bookingStudentName, registrationNumber: seat.bookingStudentReg, email: seat.bookingStudentEmail };
    state.deskStudents = [student];
    state.deskStudent = student;
    state.deskMode = false;
    state.menuOpen = false;
    try {
      await loadDeskBooking();
      await refresh("desk");
    } catch (error) {
      toast(error.message, "info");
    }
    return;
  }
  if (action === "open-floor" || action === "open-seat") {
    const id = Number(event.target.closest("[data-id]").dataset.id);
    const target =
      action === "open-seat"
        ? state.seats.find((item) => Number(item.id) === id)
        : null;
    state.selectedFloor = target ? Number(target.floor) : id;
    state.selectedSeat = target ? target.id : null;
    state.deskMode = false;
    try {
      await refresh("seats");
    } catch (error) {
      toast(error.message, "info");
    }
    return;
  }
  if (action === "toggle-menu") {
    state.menuOpen = !state.menuOpen;
    render();
    return;
  }
  if (action === "close-menu") {
    state.menuOpen = false;
    render();
    return;
  }
  if (action === "switch-auth") {
    state.view = state.view === "register" ? "login" : "register";
    render();
    return;
  }
  if (action === "logout") {
    clearInterval(pomodoroInterval);
    stopStation({ forget: true });
    localStorage.removeItem("mubas_token");
    state.user = null;
    state.view = "login";
    render();
    return;
  }
  if (action === "open-thread") {
    try {
      await openThread(event.target.closest("[data-id]").dataset.id);
      render();
    } catch (error) {
      toast(error.message, "info");
    }
    return;
  }
  if (action === "close-thread") {
    state.thread = null;
    state.messageTo = null;
    render();
    return;
  }
  if (action === "message-user" || action === "message-admins") {
    const button = event.target.closest("[data-action]");
    const target = action === "message-admins" ? { id: "admins", name: "Administrators", detail: "Library administrators" } : { id: Number(button.dataset.id), name: button.dataset.name, detail: button.dataset.detail };
    try {
      await startConversation(target);
    } catch (error) {
      toast(error.message, "info");
    }
    return;
  }
  if (action === "scan-start") {
    await startSeatScanner();
    return;
  }
  if (action === "scan-again") {
    state.scan = null;
    render();
    return;
  }
  if (action === "scan-do") {
    try {
      await doScan(event.target.closest("[data-scan]").dataset.scan);
      await loadData();
      render();
    } catch (error) {
      toast(error.message, "info");
    }
    return;
  }
  if (action === "qr-floor") {
    state.qrFloor = Number(event.target.closest("[data-id]").dataset.id);
    state.qrSheet = null;
    render();
    try {
      await loadQrSheet();
      render();
    } catch (error) {
      toast(error.message, "info");
    }
    return;
  }
  if (action === "print-qr") {
    window.print();
    return;
  }
  if (action === "report-days") {
    state.reportDays = Number(event.target.closest("[data-id]").dataset.id);
    try {
      await refresh("reports");
    } catch (error) {
      toast(error.message, "info");
    }
    return;
  }
  if (action === "map-colour") {
    state.mapColour = event.target.closest("[data-id]").dataset.id;
    render();
    return;
  }
  if (action === "select-desk-student") {
    try {
      await selectDeskStudent(event.target.closest("[data-id]").dataset.id);
    } catch (error) {
      toast(error.message, "info");
    }
    return;
  }
  if (action === "clear-desk-student") {
    state.deskStudent = null;
    state.deskBooking = null;
    state.deskNextBooking = null;
    state.deskMode = false;
    render();
    return;
  }
  if (action === "desk-choose-seat") {
    state.deskMode = true;
    state.selectedSeat = null;
    await refresh("seats");
    return;
  }
  if (action === "desk-return") {
    state.deskMode = false;
    state.selectedSeat = null;
    render();
    await refresh("desk");
    return;
  }
  if (action === "pomodoro-toggle") {
    togglePomodoro();
    return;
  }
  if (action === "pomodoro-reset") {
    resetPomodoro();
    updateTimerDisplay();
    toast("Focus timer reset.");
    return;
  }
  if (action === "pomodoro-skip") {
    state.pomodoro.phase = state.pomodoro.phase === "focus" ? "break" : "focus";
    state.pomodoro.secondsRemaining =
      Number(
        state.pomodoro.phase === "focus"
          ? state.preferences.focusMinutes
          : state.preferences.breakMinutes,
      ) * 60;
    updateTimerDisplay();
    return;
  }
  try {
    const id = event.target.closest("[data-id]")?.dataset.id;
    await runAction(action, id);
    const messages = {
      cancel: "Reservation cancelled.",
      "read-all": "Notifications marked as read.",
      "release-seat": "Seat released.",
      "disable-seat": "Seat marked out of service.",
      "enable-seat": "Seat returned to service.",
      "desk-checkin": "Student checked in.",
      "desk-checkout": "Student checked out.",
      "restore-session": "Session restored. The student can carry on studying.",
    };
    if (messages[action]) toast(messages[action]);
    if (
      action === "desk-checkin" ||
      action === "desk-checkout" ||
      action === "release-seat"
    ) {
      if (state.deskStudent) await loadDeskBooking();
      await loadData();
      render();
    } else
      await refresh(
        action === "read" || action === "read-all"
          ? "notifications"
          : state.view,
      );
  } catch (error) {
    toast(error.message, "info");
  }
});

document.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const values = Object.fromEntries(new FormData(form));
  try {
    if (form.id === "auth-form") {
      const result = await api(
        state.view === "register" ? "/auth/register" : "/auth/login",
        { method: "POST", body: JSON.stringify(values) },
      );
      localStorage.setItem("mubas_token", result.token);
      state.user = result.user;
      state.view = "overview";
      await refresh();
      if (await handlePendingScan()) render();
      return;
    }
    if (form.id === "message-form") {
      await sendMessage(form);
      render();
      return;
    }
    if (form.id === "scan-code-form") {
      await openSeatScan(values.code);
      render();
      return;
    }
    if (form.id === "people-search-form") {
      state.peopleResults = (await api(`/messages/people?query=${encodeURIComponent(values.query)}`)).people;
      if (!state.peopleResults.length) toast("Nobody found with that name, email or number.", "info");
      render();
      return;
    }
    if (form.id === "finder-form") {
      await runFinder(values);
      return;
    }
    if (form.id === "feedback-form") {
      await submitFeedback(form);
      return;
    }
    if (form.id === "reserve-form") {
      if (!state.selectedSeat)
        throw new Error("Select an available position first.");
      const result = await api("/bookings", {
        method: "POST",
        body: JSON.stringify({ seatId: state.selectedSeat, holdFrom: values.holdFrom || null, durationMinutes: readDuration(values) || null }),
      });
      state.bookings = [
        result.booking,
        ...state.bookings.filter((booking) => booking.id !== result.booking.id),
      ];
      state.selectedSeat = null;
      state.view = "booking";
      render();
      toast(
        result.booking.advance
          ? `${result.booking.seatCode} booked for ${slotLabel(values.holdFrom)}, ${formatMinutes(result.booking.requestedMinutes)}. Check in by scanning the seat QR code or at reception from ${rules().arrivalWindow} minutes before.`
          : result.booking.moving
          ? `${result.booking.seatCode} reserved. When your session ends, check in at reception to move.`
          : result.booking.reservedNext
          ? `Seat reserved next. Go to reception when it frees at ${formatDate(result.booking.holdFrom)}.`
          : `Seat reserved for ${formatMinutes(result.booking.requestedMinutes)}. Please check in with reception within ${rules().arrivalWindow} minutes.`,
      );
      try {
        await refresh("booking");
      } catch (error) {
        toast(
          `Reservation saved, but the booking list could not refresh: ${error.message}`,
          "info",
        );
      }
      return;
    }
    if (form.id === "desk-reserve-form") {
      if (!state.selectedSeat || !state.deskStudent)
        throw new Error("Select a student and an available seat first.");
      await api("/admin/bookings", {
        method: "POST",
        body: JSON.stringify({
          studentId: state.deskStudent.id,
          seatId: state.selectedSeat,
          holdFrom: values.holdFrom || null,
          durationMinutes: readDuration(values) || null,
        }),
      });
      state.deskMode = false;
      state.selectedSeat = null;
      await loadDeskBooking();
      toast(values.holdFrom && values.holdFrom !== "now" ? `Booked for ${slotLabel(values.holdFrom)}.` : "Desk reservation created.");
      await refresh("desk");
      return;
    }
    if (form.id === "desk-search-form") {
      const result = await api(
        `/admin/students?query=${encodeURIComponent(values.query)}`,
      );
      state.deskStudents = result.students || [];
      state.deskStudent = null;
      state.deskBooking = null;
      state.deskNextBooking = null;
      render();
      return;
    }
    if (form.id === "profile-form") {
      const result = await api("/auth/profile", {
        method: "PUT",
        body: JSON.stringify(values),
      });
      localStorage.setItem("mubas_token", result.token);
      state.user = result.user;
      toast("Profile saved.");
      render();
      return;
    }
    if (form.id === "preferences-form") {
      const preferences = await api("/auth/preferences", {
        method: "PUT",
        body: JSON.stringify({
          pomodoroEnabled: Boolean(values.pomodoroEnabled),
          focusMinutes: values.focusMinutes,
          breakMinutes: values.breakMinutes,
        }),
      });
      state.preferences = preferences.preferences;
      resetPomodoro();
      toast("Focus preference saved.");
      render();
      return;
    }
    if (form.dataset.userForm) {
      const id = form.dataset.id;
      const result = form.dataset.userForm === "edit"
        ? await api(`/admin/users/${id}`, { method: "PUT", body: JSON.stringify(values) })
        : await api(`/admin/users/${id}/password`, { method: "POST", body: JSON.stringify(values) });
      state.userEdit = null;
      state.userPassword = null;
      toast(result.message);
      await refresh("users");
      return;
    }
    if (form.id === "user-form") {
      await api("/admin/users", {
        method: "POST",
        body: JSON.stringify(values),
      });
      toast("Account created.");
      await refresh("users");
      return;
    }
    if (form.id === "settings-form") {
      // The survey hours are saved together as one setting.
      const survey = {};
      for (const [key, value] of Object.entries(values)) {
        if (!key.startsWith("survey_h_")) continue;
        survey[key.slice(9)] = Math.min(100, Math.max(0, Number(value) || 0));
        delete values[key];
      }
      if (Object.keys(survey).length) values.survey_busy_hours = JSON.stringify(survey);
      await api("/admin/settings", {
        method: "PUT",
        body: JSON.stringify({ settings: values }),
      });
      toast("Settings saved.");
      await refresh("settings");
    }
  } catch (error) {
    toast(error.message, "info");
  }
});

setInterval(updateSeatTimers, 1000);
setInterval(async () => {
  if (!state.user) return;
  try {
    await loadData();
    // Re-rendering the camera station would restart its video, so leave that page alone.
    if (state.view !== "station" && !isTyping()) render();
  } catch {}
}, 60000);
// While a conversation is open, check for replies every 15 seconds.
setInterval(async () => {
  if (!state.user || state.view !== "messages") return;
  try {
    const before = state.thread?.messages.length;
    if (state.thread) await openThread(state.thread.thread.id);
    else await loadInbox();
    if (!isTyping() && state.thread?.messages.length !== before) render();
  } catch {}
}, 15000);
setInterval(async () => {
  if (!isStaff() || state.view !== "cameras") return;
  try {
    await loadData();
    if (state.view === "cameras") render();
  } catch {}
}, 15000);

// True while the user has unsent text in a field, so background refreshes do not wipe it.
function isTyping() {
  const active = document.activeElement;
  return Boolean(active && ["TEXTAREA", "INPUT"].includes(active.tagName) && active.value);
}

(async () => {
  captureScanFromUrl();
  if (!localStorage.getItem("mubas_token")) return render();
  try {
    state.user = (await api("/auth/me")).user;
    await refresh();
    if (await handlePendingScan()) render();
  } catch {
    localStorage.removeItem("mubas_token");
    render();
  }
})();

// Users page search and filter: hide rows in place so the cursor stays in the search box.
function applyUserFilters() {
  let shown = 0;
  state.users.forEach((user) => {
    const row = document.querySelector(`[data-user-row="${user.id}"]`);
    const match = userMatches(user);
    if (row) row.hidden = !match;
    if (match) shown += 1;
  });
  const count = document.querySelector("#user-count");
  if (count) count.textContent = `${shown} of ${state.users.length} ${state.users.length === 1 ? "user" : "users"}`;
}
document.addEventListener("input", (event) => {
  if (event.target.id === "user-search") { state.userSearch = event.target.value; applyUserFilters(); }
});
document.addEventListener("change", (event) => {
  if (event.target.id === "scan-photo") scanPhoto(event.target.files?.[0]);
  if (event.target.id === "user-role-filter") { state.userRole = event.target.value; applyUserFilters(); }
});
