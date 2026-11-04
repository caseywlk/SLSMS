// Study planner: helps students choose when and where to study, using demand and feedback data.
// - Busy-times chart (typical demand by hour) so students can pick quieter times.
// - "Find me a seat": describe what you need, get ranked free seats.
// - Time-slot picker for booking now, later today, or tomorrow.
// - Seat insights (usual demand, session limit, ratings) and post-session feedback.
// Loaded before app.js; uses app.js helpers (state, api, render, ...) only when called.

const FEEDBACK_TAG_OPTIONS = ["Good lighting", "Quiet area", "Near resources", "Comfortable", "Has socket", "Good view"];
const FEEDBACK_DISMISSED_KEY = "mubas_feedback_dismissed";
const FEEDBACK_PROMPT_DAYS = 3;
const SLOT_STEP_MINUTES = 15;
const MIN_STUDY_MINUTES = 30;

// ---------- How long? (hours + minutes, 15-minute steps, up to the seat's demand-based limit) ----------
const clampDuration = (value, max) => {
  const minutes = Number.isFinite(Number(value)) ? Number(value) : 120;
  return Math.min(Math.max(Math.round(minutes / 15) * 15, MIN_STUDY_MINUTES), max);
};
const readDuration = (values) => Number(values.durHours || 0) * 60 + Number(values.durMins || 0);

function durationPicker(selected, max) {
  const total = clampDuration(selected, max);
  const hours = Math.floor(total / 60);
  const hourOptions = Array.from({ length: Math.floor(max / 60) + 1 }, (_, hour) => hour).filter((hour) => hour * 60 + (hour === 0 ? MIN_STUDY_MINUTES : 0) <= max);
  const minuteOptions = [0, 15, 30, 45].filter((minutes) => hours * 60 + minutes >= MIN_STUDY_MINUTES && hours * 60 + minutes <= max);
  return `<span class="duration-picker" data-max="${max}"><select name="durHours" class="duration-part" aria-label="Hours">${hourOptions.map((hour) => `<option value="${hour}" ${hour === hours ? "selected" : ""}>${hour} h</option>`).join("")}</select><select name="durMins" class="duration-part" aria-label="Minutes">${minuteOptions.map((minutes) => `<option value="${minutes}" ${minutes === total % 60 ? "selected" : ""}>${String(minutes).padStart(2, "0")} min</option>`).join("")}</select></span>`;
}

// Longest session any seat can offer (the least wanted seats get it).
const longestSession = () => rules().sessionMax || rules().shareWindow || 240;

// Plain-language reason for a seat's limit, from its popularity ranking at this time.
const seatRankTier = (seat) => {
  if (seat.topPercent === null || seat.topPercent === undefined || !state.demandReady) return "unknown";
  const max = longestSession();
  if (seat.maxSessionMinutes >= max - 15) return "quiet";
  return seat.maxSessionMinutes <= (rules().sessionMin || 60) + 45 ? "popular" : "moderate";
};
function fairShareText(seat) {
  const limit = formatMinutes(seat.maxSessionMinutes || longestSession());
  const tier = seatRankTier(seat);
  if (tier === "unknown") return `Limits are set from seat popularity once there is a week of booking history; for now sessions can be up to ${limit}.`;
  if (tier === "quiet") return `Few students want this seat at this time, so you can stay up to ${limit}.`;
  return `This seat is in the top ${seat.topPercent}% most wanted at this time, so sessions here are up to ${limit} to let more students use it.`;
}

const plannerTimeToMinutes = (time) => Number(String(time).slice(0, 2)) * 60 + Number(String(time).slice(3, 5));
const plannerMinutesToTime = (total) => `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
const addDays = (date, days) => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};

function finderState() {
  state.finder ||= { duration: 120, when: "now", socket: false, floor: "", results: null, loading: false };
  return state.finder;
}

// The library's clock, from the server, so slots match library time on any device.
function libraryNow() {
  if (state.serverNow) return state.serverNow;
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:00`;
}

// Start times every 15 minutes (the same step as the 15-minute check-in window) for the rest of today
// and all of tomorrow, while the library is open and there is time for at least a 30-minute session.
// Opening time on a date ("YYYY-MM-DD"): later on Sundays.
function openingOn(date) {
  const sunday = new Date(`${date}T12:00:00Z`).getUTCDay() === 0;
  return (sunday && rules().libraryOpenSunday) || rules().libraryOpen || "07:00";
}

function bookingSlots() {
  const [date, time] = libraryNow().split(" ");
  const open = plannerTimeToMinutes(rules().libraryOpen || "07:00");
  // Closing at or before opening (00:00) means midnight or later, so the last start is late in the evening.
  const close = plannerTimeToMinutes(rules().libraryClose || "22:00");
  const latest = Math.min((close <= open ? close + 1440 : close) - MIN_STUDY_MINUTES, 1440 - SLOT_STEP_MINUTES);
  const nowMinutes = plannerTimeToMinutes(time);
  const range = (from, day) => {
    const slots = [];
    for (let minutes = Math.ceil(Math.max(from, plannerTimeToMinutes(openingOn(day))) / SLOT_STEP_MINUTES) * SLOT_STEP_MINUTES; minutes <= latest; minutes += SLOT_STEP_MINUTES) slots.push(minutes);
    return slots;
  };
  return [
    { label: "Today", date, minutes: range(nowMinutes + 1, date) },
    { label: "Tomorrow", date: addDays(date, 1), minutes: range(0, addDays(date, 1)) },
  ];
}

// True while the library is open with time for at least a short session, so "Now" can be offered.
function libraryOpenNow() {
  const [date, time] = libraryNow().split(" ");
  const closeTime = plannerTimeToMinutes(rules().libraryClose || "22:00");
  const close = closeTime <= plannerTimeToMinutes(rules().libraryOpen || "07:00") ? closeTime + 1440 : closeTime;
  let now = plannerTimeToMinutes(time);
  let day = date;
  // Just after midnight still belongs to the previous day when the library closes after midnight.
  if (close > 1440 && now < close - 1440) {
    now += 1440;
    day = addDays(date, -1);
  }
  return now >= plannerTimeToMinutes(openingOn(day)) && close - now >= MIN_STUDY_MINUTES;
}

function firstSlotValue() {
  const group = bookingSlots().find((item) => item.minutes.length);
  return group ? `${group.date}T${plannerMinutesToTime(group.minutes[0])}` : "now";
}

function advancePolicy(value) {
  return note("calendar", `Book for ${slotLabel(value)}`, `<p>The seat stays open for others until then. Check in by scanning the seat’s QR code or at the reception desk, from ${rules().arrivalWindow} minutes before your time; if you don’t arrive within ${rules().arrivalWindow + rules().releaseWarning} minutes, the booking is released.</p>`);
}

function slotLabel(value) {
  if (!value || value === "now") return "Now";
  const [date, time] = value.split("T");
  const today = libraryNow().slice(0, 10);
  return `${date === today ? "Today" : date === addDays(today, 1) ? "Tomorrow" : date} ${time}`;
}

function whenSelect(selected = "now", allowNow = true, nowLabel = "Now") {
  const groups = bookingSlots();
  const options = groups
    .filter((group) => group.minutes.length)
    .map((group) => `<optgroup label="${group.label}">${group.minutes
      .map((minutes) => {
        const value = `${group.date}T${plannerMinutesToTime(minutes)}`;
        return `<option value="${value}" ${value === selected ? "selected" : ""}>${group.label} ${plannerMinutesToTime(minutes)}</option>`;
      })
      .join("")}</optgroup>`)
    .join("");
  allowNow = allowNow && libraryOpenNow();
  return `<select name="holdFrom" class="when-select">${allowNow ? `<option value="now" ${selected === "now" ? "selected" : ""}>${nowLabel}</option>` : ""}${options}</select>`;
}

// ---------- Seat insights ----------
function demandInsight(seat) {
  if (seat.demandScore === null || seat.demandScore === undefined || !state.demandReady) return null;
  if (seat.demandScore >= rules().highDemandThreshold) return { text: "Usually busy at this time", tone: "busy" };
  if (seat.demandScore < rules().lowDemandThreshold) return { text: "Usually quiet at this time", tone: "quiet" };
  return { text: "Moderately used at this time", tone: "medium" };
}

function ratingText(seat) {
  if (!seat.ratingCount) return "Not rated yet";
  return `★ ${Number(seat.avgRating).toFixed(1)} from ${seat.ratingCount} ${seat.ratingCount === 1 ? "rating" : "ratings"}${seat.returnRate !== null ? ` · ${Math.round(seat.returnRate * 100)}% would return` : ""}`;
}

// One-line summary combining popularity (demand) and how much students like the seat (feedback).
function seatSummary(seat) {
  const demand = demandInsight(seat);
  const wellRated = seat.ratingCount && seat.avgRating >= 4;
  if (demand?.tone === "busy" && wellRated) return "Popular and well-rated";
  if (seatRankTier(seat) === "quiet") return "Quiet — available for long sessions";
  if (wellRated) return "Well-rated by students";
  if (demand?.tone === "quiet") return "Usually quiet";
  return "";
}

function seatInsights(seat) {
  const demand = demandInsight(seat);
  const chips = [
    seat.maxSessionMinutes ? `<span class="insight-chip ${{ quiet: "good", popular: "busy", moderate: "medium" }[seatRankTier(seat)] || ""}">${icon("clock")}Up to ${formatMinutes(seat.maxSessionMinutes)}${["popular", "moderate"].includes(seatRankTier(seat)) ? ` · top ${seat.topPercent}% most wanted` : ""}</span>` : "",
    demand ? `<span class="insight-chip ${demand.tone}">${icon("chart")}${demand.text}</span>` : "",
    `<span class="insight-chip ${seat.ratingCount && seat.avgRating >= 4 ? "good" : ""}">${icon("check")}${esc(ratingText(seat))}</span>`,
    Number(seat.socket) ? `<span class="insight-chip">${icon("monitor")}${seat.type === "computer" ? "Power socket" : `Power socket · confirmed by ${seat.socketVotes} students`}</span>` : "",
    seat.nextHoldAt ? `<span class="insight-chip busy">${icon("calendar")}Booked from ${esc(slotLabel(seat.nextHoldAt.slice(0, 16).replace(" ", "T")))}</span>` : "",
  ].filter(Boolean);
  const summary = seatSummary(seat);
  return `<div class="seat-insights">${summary ? `<p class="seat-summary">${esc(summary)}</p>` : ""}<div class="insight-chips">${chips.join("")}</div></div>`;
}

// ---------- Find me a seat ----------
function seatFinder() {
  const finder = finderState();
  const results = finder.results;
  const resultMarkup = !results
    ? ""
    : results.length
      ? `<div class="finder-results">${results
          .map((seat) => {
            const summary = seatSummary(seat);
            return `<button class="finder-result" data-action="finder-select" data-id="${seat.id}"><span class="seat-chip">${esc(seat.code.split("-")[1])}</span><span class="finder-result-body"><strong>${esc(seat.code)} · ${esc(seat.type === "computer" ? "Computer station" : "Study cubicle")}</strong><small>${floorLabel(seat.floor)} · ${esc(seat.zone || "")}</small><small class="finder-result-meta">${esc(ratingText(seat))} · up to ${formatMinutes(seat.maxSessionMinutes || rules().sessionDuration)}</small>${summary ? `<em>${esc(summary)}</em>` : ""}</span>${icon("chevron")}</button>`;
          })
          .join("")}</div>`
      : `<div class="empty-inline">${icon("info")}<p>No free seat can give ${formatMinutes(finder.duration)} then — the seats that are free are shared by too many people. Try a shorter time, another floor, or a different time.</p></div>`;
  return `<section class="panel seat-finder"><div class="finder-title">${icon("search")}<div><h2>Find me a seat</h2><p>Say what you need — we’ll suggest the best free seats, quiet and well-rated first.</p></div></div><form id="finder-form" class="finder-form"><label>How long?${durationPicker(finder.duration, longestSession())}</label><label>When?${whenSelect(finder.when, true)}</label><label>Floor<select name="floor"><option value="">Any floor</option><option value="1" ${finder.floor === "1" ? "selected" : ""}>Ground Floor</option><option value="2" ${finder.floor === "2" ? "selected" : ""}>First Floor</option></select></label><label class="finder-check"><input type="checkbox" name="socket" ${finder.socket ? "checked" : ""} />Needs a power socket</label><button class="primary-button" type="submit" ${finder.loading ? "disabled" : ""}>${icon("search")}${finder.loading ? "Searching…" : "Find seats"}</button></form>${resultMarkup}</section>`;
}

async function runFinder(values) {
  const finder = finderState();
  Object.assign(finder, { duration: readDuration(values) || 120, when: values.holdFrom || "now", floor: values.floor || "", socket: Boolean(values.socket), loading: true });
  render();
  const query = new URLSearchParams({ available: "true", sort: "recommended", limit: "8", duration: String(finder.duration) });
  if (finder.when !== "now") query.set("at", finder.when);
  if (finder.floor) query.set("floor", finder.floor);
  if (finder.socket) query.set("socket", "true");
  try {
    finder.results = (await api(`/seats?${query}`)).seats || [];
  } finally {
    finder.loading = false;
  }
  render();
  document.querySelector(".finder-results, .seat-finder .empty-inline")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

// ---------- Busy times ----------
function busyTimesPanel() {
  const demand = state.demand;
  if (!demand) return "";
  const hours = demand.hours.filter((hour) => hour.seats > 0);
  const hasData = hours.some((hour) => hour.demand > 0);
  const isToday = demand.day === demand.today;
  const toggles = `<div class="segmented"><button class="${isToday ? "active" : ""}" data-action="demand-day" data-id="0">Today</button><button class="${!isToday ? "active" : ""}" data-action="demand-day" data-id="1">Tomorrow</button></div>`;
  if (!hasData) return `<section class="panel busy-panel"><div class="panel-head"><div><h2>When is the library busy?</h2><p>Typical seat use by hour, from past bookings.</p></div>${toggles}</div><div class="empty-inline">${icon("chart")}<p>Busy times will appear here once the library has a week of booking history.</p></div></section>`;
  const peak = Math.max(0.05, ...hours.map((hour) => hour.demand));
  const level = (value) => (value >= 0.5 ? "busy" : value >= 0.25 ? "medium" : "quiet");
  const upcoming = hours.filter((hour) => !isToday || hour.hour >= demand.currentHour);
  const quietest = [...upcoming].sort((a, b) => a.demand - b.demand).slice(0, 3).sort((a, b) => a.hour - b.hour);
  const bars = hours
    .map((hour) => {
      const percent = Math.round(hour.demand * 100);
      return `<div class="busy-bar ${level(hour.demand)} ${isToday && hour.hour === demand.currentHour ? "now" : ""}" title="${String(hour.hour).padStart(2, "0")}:00 — ${demand.source === "survey" ? `${percent}% of surveyed students usually visit then` : `about ${percent}% of seats usually in use`}"><i style="height:${Math.max(4, (hour.demand / peak) * 100)}%"></i><span>${String(hour.hour).padStart(2, "0")}</span></div>`;
    })
    .join("");
  return `<section class="panel busy-panel"><div class="panel-head"><div><h2>When is the library busy?</h2><p>${demand.source === "survey" ? "From the MUBAS library survey: the share of students who usually visit at each time of day. Real bookings take over after the library’s first week." : `Typical seat use by hour on ${isToday ? "a day like today" : "a day like tomorrow"}, from recent weeks of bookings.`}</p></div>${toggles}</div><div class="busy-chart">${bars}</div><div class="busy-footer"><div class="legend"><span><i class="busy-key quiet"></i>Quiet</span><span><i class="busy-key medium"></i>Moderate</span><span><i class="busy-key busy"></i>Busy</span>${isToday ? '<span><i class="busy-key now"></i>Now</span>' : ""}</div>${quietest.length ? `<p class="busy-tip">${icon("clock")}Quietest ${isToday ? "later today" : "tomorrow"}: <b>${quietest.map((hour) => `${String(hour.hour).padStart(2, "0")}:00`).join(", ")}</b></p>` : ""}</div>${demand.ready ? "" : '<p class="busy-note">Still collecting data — this gets more accurate after the first week of bookings.</p>'}</section>`;
}

async function loadDemandDay(offset) {
  const today = state.demand?.today ?? new Date().getDay();
  state.demand = await api(`/seats/demand?day=${(today + offset) % 7}`);
  render();
}

// ---------- Feedback ----------
function dismissedFeedback() {
  try {
    return JSON.parse(localStorage.getItem(FEEDBACK_DISMISSED_KEY) || "[]");
  } catch {
    return [];
  }
}

// The most recent finished session from the last few days that the student hasn't rated or dismissed.
function pendingFeedbackBooking() {
  const dismissed = dismissedFeedback();
  const cutoff = Date.now() - FEEDBACK_PROMPT_DAYS * 86400000;
  return state.bookings
    .filter((booking) => booking.status === "completed" && !booking.hasFeedback && !dismissed.includes(booking.id) && dateValue(booking.sessionStart).getTime() > cutoff)
    .sort((a, b) => dateValue(b.sessionStart) - dateValue(a.sessionStart))[0];
}

function feedbackCard(booking) {
  return `<section class="panel feedback-card"><div class="panel-head"><div><p class="page-eyebrow">Your last session · ${formatDate(booking.sessionStart)}</p><h2>How was ${esc(booking.seatCode)}?</h2><p>Your rating helps other students find good seats.</p></div><button class="text-button" data-action="feedback-dismiss" data-id="${booking.id}">Not now</button></div><form id="feedback-form" class="feedback-form" data-id="${booking.id}"><fieldset><legend>Rating</legend><div class="star-input">${[5, 4, 3, 2, 1].map((stars) => `<input type="radio" id="stars-${booking.id}-${stars}" name="rating" value="${stars}" required /><label for="stars-${booking.id}-${stars}" title="${stars} ${stars === 1 ? "star" : "stars"}">★</label>`).join("")}</div></fieldset><fieldset><legend>What did you like?</legend><div class="tag-input">${FEEDBACK_TAG_OPTIONS.map((tag, index) => `<input type="checkbox" id="tag-${booking.id}-${index}" name="tags" value="${esc(tag)}" /><label for="tag-${booking.id}-${index}">${esc(tag)}</label>`).join("")}</div></fieldset><fieldset><legend>Would you return to this seat?</legend><div class="tag-input"><input type="radio" id="return-${booking.id}-yes" name="wouldReturn" value="yes" required /><label for="return-${booking.id}-yes">Yes</label><input type="radio" id="return-${booking.id}-no" name="wouldReturn" value="no" /><label for="return-${booking.id}-no">No</label></div></fieldset><button class="primary-button" type="submit">${icon("check")}Send rating</button></form></section>`;
}

async function submitFeedback(form) {
  const bookingId = Number(form.dataset.id);
  const rating = Number(form.querySelector('input[name="rating"]:checked')?.value);
  const tags = [...form.querySelectorAll('input[name="tags"]:checked')].map((input) => input.value);
  const wouldReturn = form.querySelector('input[name="wouldReturn"]:checked')?.value === "yes";
  const result = await api(`/bookings/${bookingId}/feedback`, { method: "POST", body: JSON.stringify({ rating, tags, wouldReturn }) });
  state.bookings = state.bookings.map((booking) => (booking.id === bookingId ? { ...booking, hasFeedback: true } : booking));
  state.feedbackFor = null;
  toast(result.message);
  render();
}

// Changing hours or minutes keeps the total valid (30 min to the maximum) and redraws the choices.
document.addEventListener("change", (event) => {
  if (!event.target.matches(".duration-part")) return;
  const picker = event.target.closest(".duration-picker");
  const values = Object.fromEntries([...picker.querySelectorAll("select")].map((select) => [select.name, select.value]));
  finderState().duration = clampDuration(readDuration(values), Number(picker.dataset.max));
  render();
});

// Changing the time in a booking form updates its button and note to match.
document.addEventListener("change", (event) => {
  if (!event.target.matches("#reserve-form .when-select, #desk-reserve-form .when-select")) return;
  finderState().when = event.target.value;
  render();
});

// Click actions owned by the planner. Returns true when handled.
async function handlePlannerAction(action, event) {
  const id = event.target.closest("[data-id]")?.dataset.id;
  if (action === "finder-select") {
    const seat = state.seats.find((item) => Number(item.id) === Number(id));
    if (!seat) return true;
    // Picking a seat counts as demand for the popularity ranking (no need to wait for the answer).
    api(`/seats/${seat.id}/interest`, { method: "POST" }).catch(() => {});
    state.selectedFloor = Number(seat.floor);
    state.selectedSeat = seat.id;
    render();
    document.querySelector(".seat-inspector")?.scrollIntoView({ block: "start", behavior: "smooth" });
    return true;
  }
  if (action === "demand-day") {
    await loadDemandDay(Number(id));
    return true;
  }
  if (action === "feedback-dismiss") {
    try {
      localStorage.setItem(FEEDBACK_DISMISSED_KEY, JSON.stringify([...dismissedFeedback(), Number(id)].slice(-50)));
    } catch {}
    state.feedbackFor = null;
    render();
    return true;
  }
  if (action === "feedback-open") {
    state.feedbackFor = Number(id);
    render();
    document.querySelector(".feedback-card")?.scrollIntoView({ block: "start", behavior: "smooth" });
    return true;
  }
  return false;
}
