// Camera station: turns the cameras connected to a staff computer (USB webcams, built-in cameras, or a phone's
// cameras) into occupancy cameras. Every connected camera is listed; several can run at once, each with its
// own name and seat zones. People are detected on this device with TensorFlow.js (COCO-SSD). Only seat codes and
// occupied/free results are sent to the server — never images or video.
// Once started, cameras keep detecting — on every page and after a reload — until someone presses Stop or signs out.
// (Network CCTV cameras need a small bridge program that posts to /api/camera/observations; not part of this page.)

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
  model: null,
  modelPromise: null,
  modelLoading: false,
  devicesLoaded: false,
  finding: false,
  devices: [],
  selected: null,
  resumeTried: false,
  detectTimer: null,
  reportTimer: null,
  frame: null,
  wakeLock: null,
  armed: false,
  drawSeat: "",
  dragStart: null,
  draft: null,
  cams: {},
  config: loadStationConfig(),
};

// Saved per camera (by device id): name, seat zones, and whether it should be running.
function loadStationConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(STATION_STORAGE_KEY) || "{}");
    if (saved.cameras) return saved.cameras;
    // Older single-camera setup: kept until the first camera is found, then given to it.
    return Array.isArray(saved.zones) && saved.zones.length ? { legacy: { name: saved.cameraName || "Camera 1", zones: saved.zones, running: Boolean(saved.running) } } : {};
  } catch {
    return {};
  }
}

function saveStationConfig() {
  for (const cam of Object.values(station.cams)) station.config[cam.deviceId] = { name: cam.name, zones: cam.zones, running: cam.running };
  try {
    localStorage.setItem(STATION_STORAGE_KEY, JSON.stringify({ cameras: station.config }));
  } catch {}
}

const loadScript = (src) =>
  new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error("Could not download the detection model. Check the internet connection."));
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
  if (error?.name === "NotFoundError" || error?.name === "OverconstrainedError") return "That camera was not found. Check it is plugged in, then press Find cameras.";
  if (error?.name === "NotReadableError") return "The camera is being used by another program. Close it and try again.";
  if (/failed to fetch|network|load failed/i.test(error?.message || "")) return "Could not download the detection model (about 20 MB). Check the internet connection, then try again.";
  return error?.message || "Something went wrong with the camera.";
}

const runningCams = () => Object.values(station.cams).filter((cam) => cam.stream);
const stationRunning = () => runningCams().length > 0;
const isDetecting = () => runningCams().some((cam) => cam.zones.length) && Boolean(station.model);

// ---------- Finding cameras ----------
function camFor(device, index) {
  if (!station.cams[device.deviceId]) {
    let saved = station.config[device.deviceId];
    if (!saved && station.config.legacy && index === 0) {
      saved = station.config.legacy;
      delete station.config.legacy;
    }
    station.cams[device.deviceId] = {
      deviceId: device.deviceId,
      label: device.label || `Camera ${index + 1}`,
      name: saved?.name || device.label || `Camera ${index + 1}`,
      zones: Array.isArray(saved?.zones) ? saved.zones : [],
      running: Boolean(saved?.running),
      stream: null,
      videoEl: null,
      starting: false,
      reconnecting: false,
      reconnectTimer: null,
      persons: [],
      samples: {},
      states: {},
      sent: {},
      lastReportAt: null,
      reportError: "",
      detectError: "",
    };
  }
  station.cams[device.deviceId].label = device.label || station.cams[device.deviceId].label;
  return station.cams[device.deviceId];
}

// Lists every connected camera. Browsers only reveal camera names after permission is given once.
async function findCameras({ ask = true } = {}) {
  if (!navigator.mediaDevices?.enumerateDevices) throw new Error("This browser cannot use cameras. Use Chrome, Edge or Safari on the https:// site address.");
  station.finding = true;
  try {
    let devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === "videoinput");
    const needPermission = devices.length && devices.every((device) => !device.label || !device.deviceId);
    if (ask && (needPermission || !devices.length) && !runningCams().length) {
      const probe = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      probe.getTracks().forEach((track) => track.stop());
      devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === "videoinput");
    }
    station.devices = devices.filter((device) => device.deviceId);
    station.devices.forEach(camFor);
    station.devicesLoaded = true;
    if (!station.selected || !station.cams[station.selected]) station.selected = station.devices[0]?.deviceId || null;
    saveStationConfig();
  } finally {
    station.finding = false;
  }
}

// ---------- Status text ----------
function camStatus(cam) {
  if (cam.reconnecting) return { text: "Reconnecting…", tone: "busy" };
  if (cam.starting) return { text: "Starting…", tone: "busy" };
  if (!cam.stream) return { text: "Off", tone: "" };
  if (station.modelLoading) return { text: "Loading the person-detection model… (first time can take a minute)", tone: "busy" };
  if (station.armed && station.selected === cam.deviceId) return { text: `Drawing a zone for ${station.drawSeat} — drag a box over that seat on the video.`, tone: "busy" };
  if (!cam.zones.length) return { text: "On · draw a seat zone to start detecting", tone: "busy" };
  if (cam.detectError) return { text: `Detection problem: ${cam.detectError}`, tone: "error" };
  if (cam.reportError) return { text: `Could not send updates: ${cam.reportError}`, tone: "error" };
  if (!station.model) return { text: "On · waiting for detection", tone: "busy" };
  const people = cam.persons.length;
  const sent = cam.lastReportAt ? `last update ${new Date(cam.lastReportAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` : "measuring";
  return { text: `Detecting · ${people} ${people === 1 ? "person" : "people"} in view · ${sent}`, tone: "live" };
}

function zoneStateText(cam, seatCode) {
  const zoneState = cam.states[seatCode];
  if (!cam.stream) return "Camera off";
  if (!zoneState) return "Measuring…";
  return `${zoneState.occupied ? "Occupied" : "Free"} · ${Math.round(zoneState.confidence * 100)}% sure`;
}
const zoneChipClass = (cam, seatCode) => {
  const zoneState = cam.stream && cam.states[seatCode];
  return zoneState ? (zoneState.occupied ? "occupied" : "") : "muted";
};

// ---------- Page ----------
function stationPage() {
  if (!station.devicesLoaded && !station.finding) findCameras({ ask: false }).then(render).catch(() => {});
  const cams = station.devices.map((device) => station.cams[device.deviceId]).filter(Boolean);
  const cam = station.cams[station.selected] || null;
  const list = cams.length
    ? `<ul class="camera-list">${cams.map((item) => { const status = camStatus(item); return `<li class="camera-row ${item.deviceId === station.selected ? "selected" : ""}" data-cam-row="${esc(item.deviceId)}"><button class="camera-pick" data-action="station-select" data-cam="${esc(item.deviceId)}">${icon("camera")}<span><strong>${esc(item.name)}</strong><small data-cam-status>${esc(status.text)}</small></span></button><span class="camera-zones">${item.zones.length} ${item.zones.length === 1 ? "seat" : "seats"}</span>${item.stream || item.reconnecting ? `<button class="danger-button small" data-action="station-stop" data-cam="${esc(item.deviceId)}">Stop</button>` : `<button class="primary-button small" data-action="station-start" data-cam="${esc(item.deviceId)}" ${item.starting ? "disabled" : ""}>Start</button>`}</li>`; }).join("")}</ul>`
    : `<p class="empty-result">${station.finding ? "Looking for cameras…" : "No cameras found yet. Plug in a USB camera (or use this device's own camera), then press Find cameras."}</p>`;
  const live = Boolean(cam?.stream);
  const status = cam ? camStatus(cam) : { text: "Choose a camera", tone: "" };
  const zones = cam
    ? cam.zones.map((zone, index) => `<li class="zone-row" data-zone="${esc(zone.seatCode)}"><span class="seat-chip ${zoneChipClass(cam, zone.seatCode)}">${icon("seat")}</span><span><strong>${esc(zone.seatCode)}</strong><small data-zone-state>${esc(zoneStateText(cam, zone.seatCode))}</small></span><button class="text-button danger" data-action="station-remove-zone" data-id="${index}">Remove</button></li>`).join("")
    : "";
  const seatOptions = state.seats.filter((seat) => seat.status !== "out_of_service").map((seat) => `<option value="${esc(seat.code)}"></option>`).join("");
  const placeholder = !cam
    ? emptyState("camera", "No camera selected", "Press Find cameras to list the cameras connected to this computer.")
    : cam.reconnecting
      ? emptyState("camera", "Reconnecting the camera…", "The camera feed stopped. It will reconnect automatically.")
      : emptyState("camera", `${esc(cam.name)} is off`, "Start this camera, then draw a box around each seat it can see. Detection keeps running until you press Stop.", `<button class="primary-button large" data-action="station-start" data-cam="${esc(cam.deviceId)}" ${cam.starting ? "disabled" : ""}>${icon("camera")}${cam.starting ? "Waiting for camera permission…" : "Start this camera"}</button>`);
  const setup = cam
    ? `<label class="station-field">Camera name<input data-station-name maxlength="100" value="${esc(cam.name)}" placeholder="e.g. Ground floor west" /></label><div class="station-add"><label class="station-field">Seat code<input data-station-seat list="station-seat-codes" autocomplete="off" placeholder="e.g. GF-001" value="${esc(station.drawSeat)}" /></label><button class="${station.armed ? "primary-button" : "secondary-button"}" data-action="station-draw" ${live ? "" : "disabled"}>${icon("grid")}${station.armed ? "Cancel" : "Draw zone"}</button></div><datalist id="station-seat-codes">${seatOptions}</datalist><p class="station-hint">Type a seat code, press <b>Draw zone</b>, then drag a box over that seat on the video. Repeat for every seat this camera can see.</p><h3 class="zone-heading">Seat zones <span>${cam.zones.length}</span></h3>${cam.zones.length ? `<ul class="zone-list">${zones}</ul>` : '<p class="empty-result">No seat zones yet.</p>'}`
    : "";
  return `${header(
    "Camera station",
    "Library cameras",
    "Every camera connected to this computer is listed below. Run as many as you need at once — each one watches its own seats. Cameras confirm that checked-in students are at their seats and free seats are empty; anything that doesn’t match appears under Camera checks.",
    `<button class="secondary-button" data-action="station-find" ${station.finding ? "disabled" : ""}>${icon("search")}${station.finding ? "Looking…" : "Find cameras"}</button><button class="secondary-button" data-view="cameras">${icon("arrowLeft")}Back to camera checks</button>`,
  )}<section class="panel camera-list-panel"><div class="panel-head"><div><h2>Connected cameras <span class="count-pill">${cams.length}</span></h2><p>${runningCams().length} running. Select a camera to see its picture and mark its seats.</p></div></div>${list}</section><section class="station-layout"><div class="panel station-view"><div class="station-stage ${live ? "live" : ""} ${station.armed ? "armed" : ""}"><canvas class="station-overlay" data-station-canvas></canvas>${live ? "" : `<div class="station-placeholder">${placeholder}</div>`}</div><div class="station-controls"><p class="station-status ${status.tone}" data-station-status>${esc(cam ? `${cam.name}: ${status.text}` : status.text)}</p></div>${stationRunning() ? `<p class="station-keep">${icon("check")}<span>Running cameras keep detecting while you use other pages. Only <b>Stop</b> turns a camera off.</span></p>` : ""}</div><aside class="panel station-setup"><h2>${cam ? `Set up ${esc(cam.name)}` : "Setup"}</h2>${setup}${note("shield", "Privacy", "<p>Video never leaves this computer. Cameras only confirm who is seated — they never change bookings or seat status. Network CCTV cameras can report too, through a small bridge program using the camera integration key.</p>")}</aside></section>`;
}

function updateStationUi() {
  const cam = station.cams[station.selected];
  const statusElement = document.querySelector("[data-station-status]");
  if (statusElement && cam) {
    const status = camStatus(cam);
    statusElement.textContent = `${cam.name}: ${status.text}`;
    statusElement.className = `station-status ${status.tone}`;
  }
  document.querySelectorAll("[data-cam-row]").forEach((row) => {
    const item = station.cams[row.dataset.camRow];
    if (item) row.querySelector("[data-cam-status]").textContent = camStatus(item).text;
  });
  if (cam)
    document.querySelectorAll("[data-zone]").forEach((row) => {
      const seatCode = row.dataset.zone;
      row.querySelector("[data-zone-state]").textContent = zoneStateText(cam, seatCode);
      row.querySelector(".seat-chip").className = `seat-chip ${zoneChipClass(cam, seatCode)}`;
    });
  const mini = document.querySelector("#station-mini");
  if (mini) {
    const running = runningCams();
    const occupied = running.reduce((sum, item) => sum + Object.values(item.states).filter((zoneState) => zoneState.occupied).length, 0);
    const zones = running.reduce((sum, item) => sum + item.zones.length, 0);
    mini.querySelector("[data-station-mini-status]").textContent = station.modelLoading ? "Loading model…" : `${running.length} ${running.length === 1 ? "camera" : "cameras"} · ${occupied}/${zones} seats occupied`;
    const tones = running.map((item) => camStatus(item).tone);
    mini.className = `station-mini ${tones.includes("error") ? "error" : tones.includes("busy") ? "busy" : "live"}`;
  }
}

// Each camera has its own video element. The selected one is shown on the station page; the rest keep playing
// in a hidden holder so detection carries on everywhere.
function camVideo(cam) {
  if (!cam.videoEl) {
    const video = document.createElement("video");
    video.className = "station-video";
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("muted", "");
    cam.videoEl = video;
  }
  return cam.videoEl;
}
function hiddenHolder() {
  let holder = document.querySelector("#station-hidden");
  if (!holder) {
    holder = document.createElement("div");
    holder.id = "station-hidden";
    holder.setAttribute("aria-hidden", "true");
    document.body.appendChild(holder);
  }
  return holder;
}

// Called after every render.
function placeStationVideo() {
  resumeStationIfNeeded();
  const onStationPage = state.user && state.view === "station";
  const running = runningCams();
  const holder = hiddenHolder();
  for (const cam of running) {
    const video = camVideo(cam);
    if (video.srcObject !== cam.stream) video.srcObject = cam.stream;
    const stage = onStationPage && cam.deviceId === station.selected ? document.querySelector(".station-stage") : null;
    if (stage && video.parentElement !== stage) stage.prepend(video);
    else if (!stage && video.parentElement?.id !== "station-hidden" && !video.closest("#station-mini")) holder.appendChild(video);
    video.play().catch(() => {});
  }
  if (!running.length || onStationPage) document.querySelector("#station-mini")?.remove();
  else showStationMini(running[0]);
  if (onStationPage) mountStationCanvas();
}

function showStationMini(cam) {
  let mini = document.querySelector("#station-mini");
  if (!mini) {
    mini = document.createElement("button");
    mini.id = "station-mini";
    mini.className = "station-mini";
    mini.dataset.view = "station";
    mini.setAttribute("aria-label", "Cameras are running. Open the camera station.");
    mini.innerHTML = `<span class="station-mini-video"></span><span class="station-mini-label"><strong>Cameras on</strong><small data-station-mini-status></small></span>`;
    document.body.appendChild(mini);
  }
  const holder = mini.querySelector(".station-mini-video");
  const video = camVideo(cam);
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

// ---------- Starting and stopping ----------
function stopCam(cam, { forget = false } = {}) {
  if (forget) cam.running = false;
  clearTimeout(cam.reconnectTimer);
  cam.reconnecting = false;
  cam.stream?.getTracks().forEach((track) => track.stop());
  cam.stream = null;
  cam.persons = [];
  cam.samples = {};
  cam.states = {};
  cam.videoEl?.remove();
  if (forget) saveStationConfig();
}

// Stops every camera. Only Stop and signing out pass forget, so a reload does not turn cameras off.
function stopStation({ forget = false } = {}) {
  Object.values(station.cams).forEach((cam) => stopCam(cam, { forget }));
  if (forget) {
    for (const saved of Object.values(station.config)) saved.running = false;
    saveStationConfig();
  }
  clearTimeout(station.detectTimer);
  clearTimeout(station.reportTimer);
  station.detectTimer = null;
  station.reportTimer = null;
  station.armed = false;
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

async function openCamStream(cam) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot open cameras. Use Chrome, Edge or Safari on the https:// site address.");
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { deviceId: { exact: cam.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  // A camera can stop (unplugged, screen locked, another program took it); reconnect while it should run.
  stream.getVideoTracks().forEach((track) => track.addEventListener("ended", () => reconnectCam(cam)));
  cam.stream = stream;
  if (!station.wakeLock) await requestWakeLock();
}

async function startCam(cam) {
  if (cam.starting || cam.stream) return;
  cam.starting = true;
  render();
  const hint = setTimeout(() => toast("Allow camera access in the browser prompt. If no prompt appeared, open the site directly in Chrome, Edge or Safari.", "info"), 10000);
  try {
    await openCamStream(cam);
  } finally {
    clearTimeout(hint);
    cam.starting = false;
  }
  cam.running = true;
  saveStationConfig();
  render();
  ensureLoops();
}

function reconnectCam(cam) {
  if (!cam.running || cam.reconnecting) return;
  cam.stream?.getTracks().forEach((track) => track.stop());
  cam.stream = null;
  cam.reconnecting = true;
  updateStationUi();
  if (state.view === "station") render();
  const attempt = async () => {
    if (!cam.running) return;
    try {
      await openCamStream(cam);
      cam.reconnecting = false;
      if (state.view === "station") render();
      else placeStationVideo();
    } catch {
      cam.reconnectTimer = setTimeout(attempt, RECONNECT_DELAY_MS * 2);
    }
  };
  cam.reconnectTimer = setTimeout(attempt, RECONNECT_DELAY_MS);
}

// After a reload, cameras that were running start again by themselves.
function resumeStationIfNeeded() {
  const wanted = Object.values(station.config).some((saved) => saved.running);
  if (station.resumeTried || !wanted || !state.user || !isStaff()) return;
  station.resumeTried = true;
  findCameras({ ask: false })
    .then(async () => {
      for (const cam of Object.values(station.cams)) if (cam.running && !cam.stream) await startCam(cam);
    })
    .catch(() => {
      toast("Cameras were running on this computer. Open Cameras → Camera station to start them again.", "info");
      render();
    });
}

// One detection loop and one report loop serve every running camera.
async function ensureLoops() {
  if (!runningCams().some((cam) => cam.zones.length)) return;
  if (!station.model && !station.modelLoading) {
    station.modelLoading = true;
    updateStationUi();
    if (state.view === "station") render();
    try {
      await loadStationModel();
    } catch (error) {
      toast(cameraErrorMessage(error), "info");
    } finally {
      station.modelLoading = false;
    }
    if (state.view === "station") render();
  }
  if (!station.model) return;
  if (!station.detectTimer) detectAll();
  if (!station.reportTimer) station.reportTimer = setTimeout(reportAll, REPORT_INTERVAL_MS);
}

function selectedCamFromInput() {
  return station.cams[station.selected];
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
  const elsewhere = Object.values(station.cams).find((cam) => cam.deviceId !== station.selected && cam.zones.some((zone) => zone.seatCode === seatCode));
  if (elsewhere) toast(`${seatCode} is also watched by ${elsewhere.name}. The camera that reports last wins, so it is best to give each seat to one camera.`, "info");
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
  const cam = selectedCamFromInput();
  station.dragStart = null;
  station.draft = null;
  if (!cam) return;
  if (!draft || draft.w < 0.03 || draft.h < 0.03) return toast("Drag a larger box over the seat.", "info");
  const round = (value) => Math.round(value * 1000) / 1000;
  const seatCode = station.drawSeat;
  cam.zones = cam.zones.filter((zone) => zone.seatCode !== seatCode).concat({ seatCode, x: round(draft.x), y: round(draft.y), w: round(draft.w), h: round(draft.h) });
  delete cam.states[seatCode];
  delete cam.samples[seatCode];
  delete cam.sent[seatCode];
  station.armed = false;
  station.drawSeat = "";
  saveStationConfig();
  toast(`Zone saved for ${seatCode} on ${cam.name}.`);
  render();
  ensureLoops();
}

function drawStation() {
  station.frame = null;
  const canvas = document.querySelector("[data-station-canvas]");
  if (!canvas) return;
  const cam = station.cams[station.selected];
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
  if (cam) {
    context.lineWidth = 2 * ratio;
    context.strokeStyle = "rgba(255, 215, 0, 0.95)";
    context.setLineDash([6 * ratio, 4 * ratio]);
    cam.persons.forEach((person) => context.strokeRect(...box(person)));
    context.setLineDash([]);
    context.font = `700 ${12 * ratio}px "Source Sans 3", sans-serif`;
    cam.zones.forEach((zone) => {
      const zoneState = cam.stream && cam.states[zone.seatCode];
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
  }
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

// One person sits in one seat. A seated person's box (arms, chair, desk) often spills over the
// neighbouring seats, so each person is given only the seat that best matches where their body is:
// the seat containing the lower-middle of their box (roughly the hips), nearest centre first;
// failing that, the overlapping seat that covers most of the person.
function seatForPerson(zones, person) {
  const anchorX = person.x + person.w / 2;
  const anchorY = person.y + person.h * 0.75;
  const centreDistance = (zone) => Math.hypot(zone.x + zone.w / 2 - anchorX, zone.y + zone.h / 2 - anchorY);
  const containing = zones.filter((zone) => anchorX >= zone.x && anchorX <= zone.x + zone.w && anchorY >= zone.y && anchorY <= zone.y + zone.h);
  if (containing.length) return containing.sort((a, b) => centreDistance(a) - centreDistance(b))[0].seatCode;
  const covered = (zone) => Math.max(0, Math.min(zone.x + zone.w, person.x + person.w) - Math.max(zone.x, person.x)) * Math.max(0, Math.min(zone.y + zone.h, person.y + person.h) - Math.max(zone.y, person.y));
  const overlapping = zones.filter((zone) => zoneOverlapsPerson(zone, person));
  return overlapping.length ? overlapping.sort((a, b) => covered(b) - covered(a))[0].seatCode : null;
}

function recordSample(cam, persons) {
  cam.persons = persons;
  const taken = new Set(persons.map((person) => seatForPerson(cam.zones, person)).filter(Boolean));
  for (const zone of cam.zones) {
    const samples = (cam.samples[zone.seatCode] ||= []);
    samples.push(taken.has(zone.seatCode));
    if (samples.length > SAMPLE_WINDOW) samples.shift();
    if (samples.length < 3) continue;
    const occupiedSamples = samples.filter(Boolean).length;
    const occupied = occupiedSamples / samples.length >= 0.5;
    cam.states[zone.seatCode] = { occupied, confidence: (occupied ? occupiedSamples : samples.length - occupiedSamples) / samples.length };
  }
}

async function detectAll() {
  station.detectTimer = null;
  const cams = runningCams().filter((cam) => cam.zones.length);
  if (!cams.length || !station.model) return;
  for (const cam of cams) {
    const video = cam.videoEl;
    try {
      if (cam.stream && video && video.readyState >= 2 && video.videoWidth) {
        const predictions = await station.model.detect(video, 20, PERSON_MIN_SCORE);
        recordSample(cam, predictions.filter((prediction) => prediction.class === "person").map(({ bbox: [x, y, w, h], score }) => ({ x: x / video.videoWidth, y: y / video.videoHeight, w: w / video.videoWidth, h: h / video.videoHeight, score })));
        cam.detectError = "";
      }
    } catch (error) {
      cam.detectError = error.message;
    }
  }
  updateStationUi();
  station.detectTimer = setTimeout(detectAll, DETECT_INTERVAL_MS);
}

async function reportAll() {
  station.reportTimer = null;
  const cams = runningCams().filter((cam) => cam.zones.length);
  if (!cams.length) return;
  const now = Date.now();
  for (const cam of cams) {
    const observations = cam.zones
      .filter((zone) => {
        const zoneState = cam.states[zone.seatCode];
        const last = cam.sent[zone.seatCode];
        return zoneState && (!last || last.occupied !== zoneState.occupied || now - last.at > HEARTBEAT_MS);
      })
      .slice(0, 200)
      .map((zone) => ({ seatCode: zone.seatCode, isOccupied: cam.states[zone.seatCode].occupied, confidence: Number(cam.states[zone.seatCode].confidence.toFixed(2)) }));
    if (!observations.length) continue;
    try {
      await api("/camera/observations", { method: "POST", body: JSON.stringify({ cameraName: cam.name.trim() || "Library camera", observations }) });
      observations.forEach((item) => {
        cam.sent[item.seatCode] = { occupied: item.isOccupied, at: now };
      });
      cam.lastReportAt = now;
      cam.reportError = "";
    } catch (error) {
      cam.reportError = error.message;
    }
  }
  updateStationUi();
  station.reportTimer = setTimeout(reportAll, REPORT_INTERVAL_MS);
}

async function handleStationAction(action, event) {
  const camId = event.target.closest("[data-cam]")?.dataset.cam;
  const cam = camId ? station.cams[camId] : station.cams[station.selected];
  try {
    if (action === "station-find") {
      const pending = findCameras();
      render();
      await pending;
      render();
    }
    if (action === "station-select" && cam) {
      station.selected = cam.deviceId;
      station.armed = false;
      render();
    }
    if (action === "station-start" && cam) {
      station.selected = cam.deviceId;
      await startCam(cam);
    }
    if (action === "station-stop" && cam) {
      stopCam(cam, { forget: true });
      if (!stationRunning()) stopStation();
      toast(`${cam.name} stopped.`);
      render();
    }
    if (action === "station-draw") toggleStationDrawing();
    if (action === "station-remove-zone" && cam) {
      const [removed] = cam.zones.splice(Number(event.target.closest("[data-id]").dataset.id), 1);
      if (removed) {
        delete cam.states[removed.seatCode];
        delete cam.samples[removed.seatCode];
        delete cam.sent[removed.seatCode];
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
  const cam = station.cams[station.selected];
  if (event.target.matches("[data-station-name]") && cam) {
    cam.name = event.target.value;
    saveStationConfig();
    const row = document.querySelector(`[data-cam-row="${CSS.escape(cam.deviceId)}"] strong`);
    if (row) row.textContent = cam.name;
  }
  if (event.target.matches("[data-station-seat]")) station.drawSeat = event.target.value.trim().toUpperCase();
});

// A camera plugged in or out while the page is open.
navigator.mediaDevices?.addEventListener?.("devicechange", () => {
  if (!station.devicesLoaded) return;
  findCameras({ ask: false }).then(() => state.view === "station" && render()).catch(() => {});
});

// Coming back to the page (for example a phone used as a camera was locked): check each camera is still live.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  for (const cam of Object.values(station.cams)) {
    if (!cam.running) continue;
    const track = cam.stream?.getVideoTracks()[0];
    if (cam.stream && track?.readyState !== "ended") {
      requestWakeLock();
      cam.videoEl?.play().catch(() => {});
    } else if (!cam.starting) reconnectCam(cam);
  }
});
