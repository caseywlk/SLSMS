// Camera station: turns a staff member's phone into an occupancy camera.
// People are detected on the device with TensorFlow.js (COCO-SSD). Only seat codes and
// occupied/free results are sent to the server — never images or video.
// Once started, the station keeps detecting — on every page, after the phone locks, and after a
// reload — until someone presses Stop camera or signs out.

// Served from this site (TensorFlow.js 4.22.0, COCO-SSD 2.2.3 lite model, Apache-2.0) so detection
// works on networks that block outside CDNs.
const STATION_SCRIPTS = ["vendor/tf.min.js", "vendor/coco-ssd.min.js"];
const STATION_MODEL_URL = "models/ssdlite_mobilenet_v2/model.json";
const STATION_STORAGE_KEY = "mubas_camera_station";
const DETECT_INTERVAL_MS = 800;
const REPORT_INTERVAL_MS = 5000;
const HEARTBEAT_MS = 60000;
const RECONNECT_DELAY_MS = 3000;
const SAMPLE_WINDOW = 6;
const PERSON_MIN_SCORE = 0.5;

const station = {
  stream: null,
  videoEl: null,
  model: null,
  modelPromise: null,
  modelLoading: false,
  starting: false,
  reconnecting: false,
  reconnectTimer: null,
  resumeTried: false,
  detecting: false,
  detectTimer: null,
  reportTimer: null,
  frame: null,
  wakeLock: null,
  persons: [],
  samples: {},
  states: {},
  sent: {},
  armed: false,
  drawSeat: "",
  dragStart: null,
  draft: null,
  lastReportAt: null,
  reportError: "",
  detectError: "",
  ...loadStationConfig(),
};

function loadStationConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(STATION_STORAGE_KEY) || "{}");
    return {
      cameraName: saved.cameraName || "Phone camera",
      zones: Array.isArray(saved.zones) ? saved.zones : [],
      // True while the station should be running, so it resumes after a reload.
      running: Boolean(saved.running),
    };
  } catch {
    return { cameraName: "Phone camera", zones: [], running: false };
  }
}

function saveStationConfig() {
  try {
    localStorage.setItem(
      STATION_STORAGE_KEY,
      JSON.stringify({ cameraName: station.cameraName, zones: station.zones, running: station.running }),
    );
  } catch {}
}

const loadScript = (src) =>
  new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = () =>
      reject(new Error("Could not download the detection model. Check the internet connection."));
    document.head.appendChild(script);
  });

async function loadStationModel() {
  if (station.model) return station.model;
  if (!station.modelPromise) {
    station.modelPromise = (async () => {
      if (!window.cocoSsd) for (const src of STATION_SCRIPTS) await loadScript(src);
      return window.cocoSsd.load({ base: "lite_mobilenet_v2", modelUrl: STATION_MODEL_URL });
    })();
  }
  try {
    station.model = await station.modelPromise;
    return station.model;
  } catch (error) {
    station.modelPromise = null;
    throw error;
  }
}

function cameraErrorMessage(error) {
  if (error?.name === "NotAllowedError") return "Camera permission was blocked. Allow camera access for this site in the browser settings, then try again.";
  if (error?.name === "NotFoundError") return "No camera was found on this device.";
  if (error?.name === "NotReadableError") return "The camera is being used by another app. Close it and try again.";
  if (/failed to fetch|network|load failed/i.test(error?.message || "")) return "Could not download the detection model (about 20 MB). Check the phone’s internet connection, then press Resume detection.";
  return error?.message || "Something went wrong with the camera.";
}

function stationStatus() {
  if (station.reconnecting) return { text: "Reconnecting the camera…", tone: "busy" };
  if (!station.stream) return { text: "Camera off", tone: "" };
  if (station.modelLoading) return { text: "Loading the person-detection model… (first time can take a minute)", tone: "busy" };
  if (station.armed) return { text: `Drawing a zone for ${station.drawSeat} — drag a box over that seat on the video.`, tone: "busy" };
  if (!station.zones.length) return { text: "Camera on · draw a seat zone to start detecting", tone: "busy" };
  if (!station.detecting) return { text: "Camera on · detection paused", tone: "" };
  if (station.detectError) return { text: `Detection problem: ${station.detectError}`, tone: "error" };
  if (station.reportError) return { text: `Could not send updates: ${station.reportError}`, tone: "error" };
  const people = station.persons.length;
  const sent = station.lastReportAt
    ? `last update sent at ${new Date(station.lastReportAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`
    : "measuring before the first update";
  return { text: `Detecting · ${people} ${people === 1 ? "person" : "people"} in view · ${sent}`, tone: "live" };
}

function zoneStateText(seatCode) {
  const zoneState = station.states[seatCode];
  if (!station.detecting) return "Not detecting";
  if (!zoneState) return "Measuring…";
  return `${zoneState.occupied ? "Occupied" : "Free"} · ${Math.round(zoneState.confidence * 100)}% sure`;
}

const zoneChipClass = (seatCode) => {
  const zoneState = station.detecting && station.states[seatCode];
  return zoneState ? (zoneState.occupied ? "occupied" : "") : "muted";
};

function stationPage() {
  const status = stationStatus();
  const live = Boolean(station.stream);
  const zones = station.zones
    .map(
      (zone, index) =>
        `<li class="zone-row" data-zone="${esc(zone.seatCode)}"><span class="seat-chip ${zoneChipClass(zone.seatCode)}">${icon("seat")}</span><span><strong>${esc(zone.seatCode)}</strong><small data-zone-state>${esc(zoneStateText(zone.seatCode))}</small></span><button class="text-button danger" data-action="station-remove-zone" data-id="${index}">Remove</button></li>`,
    )
    .join("");
  const seatOptions = state.seats
    .filter((seat) => seat.status !== "out_of_service")
    .map((seat) => `<option value="${esc(seat.code)}"></option>`)
    .join("");
  const controls = live
    ? `${station.zones.length ? `<button class="secondary-button" data-action="station-detect" ${station.modelLoading ? "disabled" : ""}>${icon(station.detecting ? "clock" : "check")}${station.detecting ? "Pause detection" : station.modelLoading ? "Loading model…" : "Resume detection"}</button>` : ""}<button class="danger-button" data-action="station-stop">${icon("x")}Stop camera</button>`
    : "";
  const placeholder = station.reconnecting
    ? emptyState("camera", "Reconnecting the camera…", "The camera feed stopped (for example when the phone was locked). It will reconnect automatically.")
    : emptyState("camera", "Camera is off", "Start the camera, then draw a box around each seat the phone can see. Detection then keeps running until you press Stop camera.", `<button class="primary-button large" data-action="station-camera" ${station.starting ? "disabled" : ""}>${icon("camera")}${station.starting ? "Waiting for camera permission…" : "Start camera"}</button>`);
  return `${header(
    "Camera station",
    "Use this phone as a camera",
    "Point the phone at a group of seats and mark each seat once. The camera confirms that checked-in students are at their seats and free seats are empty; anything that doesn’t match appears under Camera checks.",
    `<button class="secondary-button" data-view="cameras">${icon("arrowLeft")}Back to cameras</button>`,
  )}<section class="station-layout"><div class="panel station-view"><div class="station-stage ${live ? "live" : ""} ${station.armed ? "armed" : ""}"><canvas class="station-overlay" data-station-canvas></canvas>${live ? "" : `<div class="station-placeholder">${placeholder}</div>`}</div><div class="station-controls"><p class="station-status ${status.tone}" data-station-status>${esc(status.text)}</p><div class="station-buttons">${controls}</div></div>${live ? `<p class="station-keep">${icon("check")}<span>Keeps detecting while you use other pages or the phone locks. Only <b>Stop camera</b> turns it off.</span></p>` : ""}</div><aside class="panel station-setup"><h2>Setup</h2><label class="station-field">Camera name<input data-station-name maxlength="100" value="${esc(station.cameraName)}" placeholder="e.g. Ground floor west" /></label><div class="station-add"><label class="station-field">Seat code<input data-station-seat list="station-seat-codes" autocomplete="off" placeholder="e.g. GF-001" value="${esc(station.drawSeat)}" /></label><button class="${station.armed ? "primary-button" : "secondary-button"}" data-action="station-draw" ${live ? "" : "disabled"}>${icon("grid")}${station.armed ? "Cancel" : "Draw zone"}</button></div><datalist id="station-seat-codes">${seatOptions}</datalist><p class="station-hint">Type a seat code, press <b>Draw zone</b>, then drag a box over that seat on the video. Repeat for every seat in view.</p><h3 class="zone-heading">Seat zones <span>${station.zones.length}</span></h3>${station.zones.length ? `<ul class="zone-list">${zones}</ul>` : '<p class="empty-result">No seat zones yet.</p>'}${note("shield", "Privacy", "<p>Video never leaves this phone. The camera only confirms who is seated — it never changes bookings or seat status.</p>")}</aside></section>`;
}

function updateStationUi() {
  const status = stationStatus();
  const statusElement = document.querySelector("[data-station-status]");
  if (statusElement) {
    statusElement.textContent = status.text;
    statusElement.className = `station-status ${status.tone}`;
  }
  document.querySelectorAll("[data-zone]").forEach((row) => {
    const seatCode = row.dataset.zone;
    row.querySelector("[data-zone-state]").textContent = zoneStateText(seatCode);
    row.querySelector(".seat-chip").className = `seat-chip ${zoneChipClass(seatCode)}`;
  });
  const mini = document.querySelector("#station-mini");
  if (mini) {
    const occupied = Object.values(station.states).filter((zoneState) => zoneState.occupied).length;
    mini.querySelector("[data-station-mini-status]").textContent = station.reconnecting
      ? "Reconnecting…"
      : station.detecting
        ? `Detecting · ${occupied}/${station.zones.length} seats occupied`
        : station.modelLoading ? "Loading model…" : "Detection paused";
    mini.className = `station-mini ${status.tone}`;
  }
}

// One video element for the whole session, so detection keeps running while pages change.
function stationVideo() {
  if (!station.videoEl) {
    const video = document.createElement("video");
    video.className = "station-video";
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("muted", "");
    station.videoEl = video;
  }
  return station.videoEl;
}

// Called after every render: shows the video on the camera page, or in a small floating preview elsewhere.
function placeStationVideo() {
  resumeStationIfNeeded();
  const onStationPage = state.user && state.view === "station";
  if (!station.stream) {
    document.querySelector("#station-mini")?.remove();
    if (onStationPage) mountStationCanvas();
    return;
  }
  const video = stationVideo();
  if (video.srcObject !== station.stream) video.srcObject = station.stream;
  if (onStationPage) {
    document.querySelector("#station-mini")?.remove();
    const stage = document.querySelector(".station-stage");
    if (stage && video.parentElement !== stage) stage.prepend(video);
    mountStationCanvas();
  } else {
    showStationMini(video);
  }
  video.play().catch(() => {});
}

function showStationMini(video) {
  let mini = document.querySelector("#station-mini");
  if (!mini) {
    mini = document.createElement("button");
    mini.id = "station-mini";
    mini.className = "station-mini";
    mini.dataset.view = "station";
    mini.setAttribute("aria-label", "Camera station is running. Open it.");
    mini.innerHTML = `<span class="station-mini-video"></span><span class="station-mini-label"><strong>Camera on</strong><small data-station-mini-status></small></span>`;
    document.body.appendChild(mini);
  }
  const holder = mini.querySelector(".station-mini-video");
  if (video.parentElement !== holder) holder.appendChild(video);
  updateStationUi();
}

function mountStationCanvas() {
  const canvas = document.querySelector("[data-station-canvas]");
  if (!canvas) return;
  canvas.addEventListener("pointerdown", stationPointerDown);
  canvas.addEventListener("pointermove", stationPointerMove);
  canvas.addEventListener("pointerup", stationPointerUp);
  canvas.addEventListener("pointercancel", () => {
    station.dragStart = null;
    station.draft = null;
  });
  if (!station.frame) station.frame = requestAnimationFrame(drawStation);
}

// Stops everything. Only Stop camera and signing out pass forget, so a reload does not turn it off.
function stopStation({ forget = false } = {}) {
  if (forget && station.running) {
    station.running = false;
    saveStationConfig();
  }
  if (!station.stream && !station.detecting && !station.modelLoading && !station.reconnecting) return;
  station.detecting = false;
  station.reconnecting = false;
  clearTimeout(station.detectTimer);
  clearTimeout(station.reportTimer);
  clearTimeout(station.reconnectTimer);
  station.stream?.getTracks().forEach((track) => track.stop());
  station.stream = null;
  station.persons = [];
  station.samples = {};
  station.states = {};
  station.armed = false;
  station.dragStart = null;
  station.draft = null;
  station.wakeLock?.release?.().catch(() => {});
  station.wakeLock = null;
  document.querySelector("#station-mini")?.remove();
}

async function requestWakeLock() {
  try {
    station.wakeLock = (await navigator.wakeLock?.request("screen")) || null;
  } catch {
    station.wakeLock = null;
  }
}

async function openCameraStream() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot open the camera. Use Chrome or Safari on the https:// site address.");
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  // The phone can end the feed (screen lock, another app took the camera); reconnect while it should run.
  stream.getVideoTracks().forEach((track) => track.addEventListener("ended", () => reconnectStationCamera()));
  station.stream = stream;
  station.hadStream = true;
  await requestWakeLock();
}

async function startStationCamera() {
  if (station.starting || station.stream) return;
  station.starting = true;
  render();
  // The permission prompt can be missed, or never shown inside in-app browsers (WhatsApp, Facebook).
  const hint = setTimeout(() => toast("Allow camera access in the browser prompt. If no prompt appeared, open the site directly in Chrome or Safari.", "info"), 10000);
  try {
    await openCameraStream();
  } finally {
    clearTimeout(hint);
    station.starting = false;
  }
  station.running = true;
  saveStationConfig();
  render();
  await startStationDetection();
}

function reconnectStationCamera() {
  if (!station.running || station.reconnecting) return;
  station.stream?.getTracks().forEach((track) => track.stop());
  station.stream = null;
  station.reconnecting = true;
  updateStationUi();
  if (state.view === "station") render();
  const attempt = async () => {
    if (!station.running) return;
    try {
      await openCameraStream();
      station.reconnecting = false;
      if (state.view === "station") render();
      else placeStationVideo();
      updateStationUi();
    } catch {
      station.reconnectTimer = setTimeout(attempt, RECONNECT_DELAY_MS * 2);
    }
  };
  station.reconnectTimer = setTimeout(attempt, RECONNECT_DELAY_MS);
}

// After a reload, a phone that was running as a camera turns the camera back on by itself.
function resumeStationIfNeeded() {
  if (station.resumeTried || !station.running || !state.user || !isStaff() || station.stream || station.starting) return;
  station.resumeTried = true;
  startStationCamera().catch(() => {
    toast("This phone was running as a camera. Open Cameras → Use this phone as a camera to start it again.", "info");
    render();
  });
}

// Starts the detection loop once the camera is on and at least one seat is marked. Safe to call repeatedly.
async function startStationDetection() {
  if (station.detecting || station.modelLoading || !station.stream || !station.zones.length) return;
  station.modelLoading = true;
  updateStationUi();
  if (state.view === "station") render();
  try {
    await loadStationModel();
  } finally {
    station.modelLoading = false;
  }
  if (!station.stream && !station.reconnecting) return;
  station.detecting = true;
  station.samples = {};
  station.states = {};
  station.detectError = "";
  station.reportError = "";
  if (state.view === "station") render();
  detectOnce();
  station.reportTimer = setTimeout(reportStation, REPORT_INTERVAL_MS);
}

async function toggleStationDetection() {
  if (!station.detecting) return startStationDetection();
  station.detecting = false;
  clearTimeout(station.detectTimer);
  clearTimeout(station.reportTimer);
  station.persons = [];
  render();
}

function toggleStationDrawing() {
  if (station.armed) {
    station.armed = false;
    render();
    return;
  }
  const seatCode = String(document.querySelector("[data-station-seat]")?.value || "").trim().toUpperCase();
  if (!state.seats.some((seat) => seat.code === seatCode)) {
    toast(seatCode ? `${seatCode} is not a seat on the floor plans.` : "Type a seat code first, e.g. GF-001.", "info");
    return;
  }
  station.drawSeat = seatCode;
  station.armed = true;
  render();
}

const clampUnit = (value) => Math.min(1, Math.max(0, value));
function pointFromEvent(event) {
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: clampUnit((event.clientX - rect.left) / rect.width), y: clampUnit((event.clientY - rect.top) / rect.height) };
}

function stationPointerDown(event) {
  if (!station.armed) return;
  event.preventDefault();
  event.currentTarget.setPointerCapture(event.pointerId);
  station.dragStart = pointFromEvent(event);
  station.draft = { ...station.dragStart, w: 0, h: 0 };
}

function stationPointerMove(event) {
  if (!station.dragStart) return;
  const point = pointFromEvent(event);
  const start = station.dragStart;
  station.draft = { x: Math.min(start.x, point.x), y: Math.min(start.y, point.y), w: Math.abs(point.x - start.x), h: Math.abs(point.y - start.y) };
}

function stationPointerUp() {
  if (!station.dragStart) return;
  const draft = station.draft;
  station.dragStart = null;
  station.draft = null;
  if (!draft || draft.w < 0.03 || draft.h < 0.03) return toast("Drag a larger box over the seat.", "info");
  const round = (value) => Math.round(value * 1000) / 1000;
  const seatCode = station.drawSeat;
  station.zones = station.zones
    .filter((zone) => zone.seatCode !== seatCode)
    .concat({ seatCode, x: round(draft.x), y: round(draft.y), w: round(draft.w), h: round(draft.h) });
  delete station.states[seatCode];
  delete station.samples[seatCode];
  delete station.sent[seatCode];
  station.armed = false;
  station.drawSeat = "";
  saveStationConfig();
  toast(`Zone saved for ${seatCode}.`);
  render();
  // The first zone starts detection; later zones join the running loop.
  startStationDetection().catch((error) => toast(cameraErrorMessage(error), "info"));
}

function drawStation() {
  station.frame = null;
  const canvas = document.querySelector("[data-station-canvas]");
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(rect.width * ratio);
  const height = Math.round(rect.height * ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext("2d");
  context.clearRect(0, 0, width, height);
  const box = (item) => [item.x * width, item.y * height, item.w * width, item.h * height];

  context.lineWidth = 2 * ratio;
  context.strokeStyle = "rgba(255, 215, 0, 0.95)";
  context.setLineDash([6 * ratio, 4 * ratio]);
  station.persons.forEach((person) => context.strokeRect(...box(person)));
  context.setLineDash([]);

  context.font = `700 ${12 * ratio}px "Source Sans 3", sans-serif`;
  station.zones.forEach((zone) => {
    const zoneState = station.detecting && station.states[zone.seatCode];
    const color = !zoneState ? "#9fb3a6" : zoneState.occupied ? "#e07b1a" : "#3f9f6b";
    const [x, y, w, h] = box(zone);
    context.fillStyle = `${color}33`;
    context.fillRect(x, y, w, h);
    context.lineWidth = 3 * ratio;
    context.strokeStyle = color;
    context.strokeRect(x, y, w, h);
    const labelHeight = 18 * ratio;
    const labelY = y - labelHeight < 0 ? y : y - labelHeight;
    context.fillStyle = color;
    context.fillRect(x, labelY, context.measureText(zone.seatCode).width + 10 * ratio, labelHeight);
    context.fillStyle = "#fff";
    context.fillText(zone.seatCode, x + 5 * ratio, labelY + 13 * ratio);
  });

  if (station.draft) {
    context.lineWidth = 2 * ratio;
    context.strokeStyle = "#ffd700";
    context.setLineDash([8 * ratio, 5 * ratio]);
    context.strokeRect(...box(station.draft));
    context.setLineDash([]);
  }
  station.frame = requestAnimationFrame(drawStation);
}

function zoneOverlapsPerson(zone, person) {
  const overlapX = Math.max(0, Math.min(zone.x + zone.w, person.x + person.w) - Math.max(zone.x, person.x));
  const overlapY = Math.max(0, Math.min(zone.y + zone.h, person.y + person.h) - Math.max(zone.y, person.y));
  const overlap = overlapX * overlapY;
  return overlap / (zone.w * zone.h) >= 0.25 || overlap / (person.w * person.h) >= 0.4;
}

function recordStationSample(persons) {
  station.persons = persons;
  for (const zone of station.zones) {
    const samples = (station.samples[zone.seatCode] ||= []);
    samples.push(persons.some((person) => zoneOverlapsPerson(zone, person)));
    if (samples.length > SAMPLE_WINDOW) samples.shift();
    if (samples.length < 3) continue;
    const occupiedSamples = samples.filter(Boolean).length;
    const occupied = occupiedSamples / samples.length >= 0.5;
    station.states[zone.seatCode] = {
      occupied,
      confidence: (occupied ? occupiedSamples : samples.length - occupiedSamples) / samples.length,
    };
  }
}

async function detectOnce() {
  if (!station.detecting) return;
  const video = station.videoEl;
  try {
    // While the camera reconnects there are no frames; keep the loop alive and pick up again after.
    if (station.stream && video && video.readyState >= 2 && video.videoWidth) {
      const predictions = await station.model.detect(video, 20, PERSON_MIN_SCORE);
      recordStationSample(
        predictions
          .filter((prediction) => prediction.class === "person")
          .map(({ bbox: [x, y, w, h], score }) => ({ x: x / video.videoWidth, y: y / video.videoHeight, w: w / video.videoWidth, h: h / video.videoHeight, score })),
      );
      station.detectError = "";
    }
  } catch (error) {
    station.detectError = error.message;
  }
  updateStationUi();
  if (station.detecting) station.detectTimer = setTimeout(detectOnce, DETECT_INTERVAL_MS);
}

async function reportStation() {
  if (!station.detecting) return;
  const now = Date.now();
  const observations = station.stream
    ? station.zones
        .filter((zone) => {
          const zoneState = station.states[zone.seatCode];
          const last = station.sent[zone.seatCode];
          return zoneState && (!last || last.occupied !== zoneState.occupied || now - last.at > HEARTBEAT_MS);
        })
        .slice(0, 200)
        .map((zone) => ({
          seatCode: zone.seatCode,
          isOccupied: station.states[zone.seatCode].occupied,
          confidence: Number(station.states[zone.seatCode].confidence.toFixed(2)),
        }))
    : [];
  if (observations.length) {
    try {
      await api("/camera/observations", {
        method: "POST",
        body: JSON.stringify({ cameraName: station.cameraName.trim() || "Phone camera", observations }),
      });
      observations.forEach((item) => {
        station.sent[item.seatCode] = { occupied: item.isOccupied, at: now };
      });
      station.lastReportAt = now;
      station.reportError = "";
    } catch (error) {
      station.reportError = error.message;
    }
    updateStationUi();
  }
  if (station.detecting) station.reportTimer = setTimeout(reportStation, REPORT_INTERVAL_MS);
}

async function handleStationAction(action, event) {
  try {
    if (action === "station-camera") await startStationCamera();
    if (action === "station-stop") {
      stopStation({ forget: true });
      toast("Camera stopped.");
      render();
    }
    if (action === "station-detect") await toggleStationDetection();
    if (action === "station-draw") toggleStationDrawing();
    if (action === "station-remove-zone") {
      const [removed] = station.zones.splice(Number(event.target.closest("[data-id]").dataset.id), 1);
      if (removed) {
        delete station.states[removed.seatCode];
        delete station.samples[removed.seatCode];
        delete station.sent[removed.seatCode];
      }
      saveStationConfig();
      render();
    }
  } catch (error) {
    toast(cameraErrorMessage(error), "info");
    render();
  }
}

document.addEventListener("input", (event) => {
  if (event.target.matches("[data-station-name]")) {
    station.cameraName = event.target.value;
    saveStationConfig();
  }
  if (event.target.matches("[data-station-seat]")) station.drawSeat = event.target.value.trim().toUpperCase();
});

// Coming back to the page after the phone locked: take back the screen lock and check the camera is still live.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !station.running) return;
  const track = station.stream?.getVideoTracks()[0];
  if (station.stream && track?.readyState !== "ended") {
    requestWakeLock();
    station.videoEl?.play().catch(() => {});
  } else if (!station.starting && station.hadStream) {
    reconnectStationCamera();
  }
});
