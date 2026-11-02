// Messages (students ↔ Reception, librarians ↔ administrators), the seat QR scan page, and printable seat QR codes.
// Uses the shared helpers and state from app.js.

const SENDER_LABELS = { Student: "Student", Staff: "Librarian", Admin: "Administrator" };

function threadTitle(thread) {
  if (thread.kind === "admins") return thread.mine ? "Administrators" : `${thread.ownerName} · Librarian`;
  return thread.mine ? "Reception" : thread.ownerName;
}
function threadSubtitle(thread) {
  if (thread.kind === "admins") return thread.mine ? "Library administrators" : "Librarian ↔ administrators";
  return thread.mine ? "Library staff at the desk" : thread.ownerRegistration || "Student";
}

function messageBubble(message) {
  // Students see staff replies as "Reception"; staff see who wrote each message.
  const from = message.mine
    ? "You"
    : state.user.role === "student"
      ? `Reception · ${message.senderName.split(" ")[0]}`
      : `${message.senderName}${message.senderRole ? ` · ${SENDER_LABELS[message.senderRole] || message.senderRole}` : ""}`;
  return `<div class="message ${message.mine ? "mine" : ""}"><p>${esc(message.body).replace(/\n/g, "<br />")}</p><small>${esc(from)} · ${formatDate(message.createdAt)}</small></div>`;
}

function conversationPanel() {
  const thread = state.thread;
  const target = state.messageTo;
  const studentStart = state.user.role === "student" && !thread;
  if (!thread && !target && !studentStart)
    return `<section class="panel conversation">${emptyState("message", "Choose a conversation", state.user.role === "admin" ? "Open a conversation on the left, or find a student or librarian to write to." : "Open a conversation on the left, find a student to write to, or message the administrators.")}</section>`;
  const title = thread ? threadTitle(state.inbox.threads.find((item) => item.id === thread.thread.id) || { kind: thread.thread.kind, mine: Number(thread.thread.ownerId) === Number(state.user.id), ownerName: target?.name || "" }) : studentStart ? "Reception" : target.name;
  const intro = studentStart
    ? `<div class="conversation-intro">${icon("desk")}<p>Ask the library staff anything — a lost item, a problem with your seat, or help with a booking. Any librarian on duty can answer.</p></div>`
    : !thread
      ? `<div class="conversation-intro">${icon("message")}<p>Start a conversation with ${esc(target.name)}. They will see it in their Messages.</p></div>`
      : "";
  const messages = thread ? thread.messages.map(messageBubble).join("") : "";
  return `<section class="panel conversation"><div class="conversation-head"><div><h2>${esc(title)}</h2>${state.messageTo?.detail ? `<p>${esc(state.messageTo.detail)}</p>` : ""}</div>${thread || target ? `<button class="text-button" data-action="close-thread">Close</button>` : ""}</div><div class="message-list" id="message-list">${intro}${messages}</div><form id="message-form" class="message-form"><textarea name="body" rows="2" maxlength="2000" required placeholder="Write a message…"></textarea><button class="primary-button" type="submit">${icon("check")}Send</button></form></section>`;
}

function messagesPage() {
  const inbox = state.inbox || { threads: [], unread: 0 };
  if (state.user.role === "student")
    return `${header("Messages", "Reception", "Write to the library staff. Replies appear here and as a badge on Messages.")}<section class="messages-layout single">${conversationPanel()}</section>`;
  const threads = inbox.threads
    .map((thread) => `<button class="thread-item ${state.thread?.thread.id === thread.id ? "selected" : ""} ${thread.unread ? "unread" : ""}" data-action="open-thread" data-id="${thread.id}"><span class="user-avatar small">${esc(initials(threadTitle(thread)))}</span><span><strong>${esc(threadTitle(thread))}</strong><small>${esc(threadSubtitle(thread))}</small><em>${esc(String(thread.lastBody || "").slice(0, 80))}</em></span>${thread.unread ? `<i class="thread-badge">${thread.unread}</i>` : `<time>${formatDate(thread.lastMessageAt)}</time>`}</button>`)
    .join("");
  const people = (state.peopleResults || [])
    .map((person) => `<button class="student-result" data-action="message-user" data-id="${person.id}" data-name="${esc(person.fullName)}" data-detail="${esc(person.role === "Student" ? person.registrationNumber || person.email : "Librarian")}"><span class="user-avatar small">${esc(initials(person.fullName))}</span><span><strong>${esc(person.fullName)}</strong><small>${esc(person.role === "Student" ? person.registrationNumber || person.email : "Librarian")}</small></span>${icon("chevron")}</button>`)
    .join("");
  const adminButton = state.user.role === "librarian" ? `<button class="secondary-button full-width" data-action="message-admins">${icon("shield")}Message the administrators</button>` : "";
  return `${header("Messages", "Conversations", state.user.role === "admin" ? "Students write to Reception and librarians write to the administrators. Any of you can answer." : "Students write to Reception; any librarian on duty can answer. You can also message a student directly.")}<section class="messages-layout"><aside class="panel thread-panel"><form id="people-search-form" class="desk-search"><span class="search-field">${icon("search")}<input name="query" minlength="2" required placeholder="${state.user.role === "admin" ? "Find a student or librarian" : "Find a student"}" autocomplete="off" /></span><button class="secondary-button" type="submit">Find</button></form>${people ? `<div class="student-results">${people}</div>` : ""}${adminButton}<div class="thread-list">${threads || '<p class="empty-result">No conversations yet.</p>'}</div></aside>${conversationPanel()}</section>`;
}

async function loadInbox() {
  state.inbox = await api("/messages");
}

async function openThread(id) {
  state.thread = await api(`/messages/threads/${id}`);
  state.messageTo = null;
  await loadInbox();
}

// The student's own Reception conversation opens straight away.
async function openStudentThread() {
  const own = state.inbox?.threads.find((thread) => thread.mine);
  if (own) await openThread(own.id);
  else state.thread = null;
}

async function sendMessage(form) {
  const body = new FormData(form).get("body");
  let result;
  if (state.thread) result = await api(`/messages/threads/${state.thread.thread.id}`, { method: "POST", body: JSON.stringify({ body }) });
  else {
    const to = state.user.role === "student" ? "reception" : state.messageTo?.id;
    result = await api("/messages", { method: "POST", body: JSON.stringify({ to, body }) });
  }
  await openThread(result.threadId);
}

// Starts a conversation with someone (from the people search, the reception desk, or "message the administrators").
async function startConversation(target) {
  state.view = "messages";
  state.peopleResults = [];
  await loadInbox();
  const existing = state.inbox.threads.find((thread) => (target.id === "admins" ? thread.kind === "admins" && thread.mine : Number(thread.ownerId) === Number(target.id) && !thread.mine));
  if (existing) await openThread(existing.id);
  else {
    state.thread = null;
    state.messageTo = target;
  }
  render();
}

function scrollMessages() {
  const list = document.querySelector("#message-list");
  if (list) list.scrollTop = list.scrollHeight;
}

// ---------- Seat QR scan ----------
const pendingScanKey = "mubas_scan_seat";
function captureScanFromUrl() {
  const seat = new URLSearchParams(location.search).get("seat");
  if (!seat) return;
  try { sessionStorage.setItem(pendingScanKey, seat); } catch {}
  history.replaceState(null, "", location.pathname);
}
function pendingScan() {
  try { return sessionStorage.getItem(pendingScanKey); } catch { return null; }
}
function clearPendingScan() {
  try { sessionStorage.removeItem(pendingScanKey); } catch {}
}

// After sign-in: students get the scan page; staff are shown the seat on the map.
async function handlePendingScan() {
  const code = pendingScan();
  if (!code || !state.user) return false;
  clearPendingScan();
  if (state.user.role !== "student") {
    const seat = state.seats.find((item) => item.code.toUpperCase() === code.toUpperCase());
    if (seat) {
      state.selectedFloor = Number(seat.floor);
      state.selectedSeat = seat.id;
      state.view = "seats";
    }
    return Boolean(seat);
  }
  await openSeatScan(code);
  return true;
}

// Shows what the student can do at a seat (from a scan, a photo, or a typed seat code).
async function openSeatScan(rawCode) {
  stopSeatScanner();
  const code = String(rawCode || "").trim().toUpperCase();
  state.scan = { code, data: null, error: null };
  try {
    state.scan.data = await api(`/bookings/scan/${encodeURIComponent(code)}`);
  } catch (error) {
    state.scan.error = error.message;
  }
  state.view = "scan";
}

// ---------- Scanning inside the app ----------
// jsQR (Apache-2.0) is served from this site, and is only downloaded when a student opens the scanner.
const scanner = { stream: null, timer: null, starting: false, error: "", decoderPromise: null };

function loadQrDecoder() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  scanner.decoderPromise ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "vendor/jsQR.js";
    script.onload = () => resolve(window.jsQR);
    script.onerror = () => {
      scanner.decoderPromise = null;
      reject(new Error("Could not load the QR scanner. Check the internet connection."));
    };
    document.head.appendChild(script);
  });
  return scanner.decoderPromise;
}

// Accepts this library's seat links and plain seat codes; anything else is not opened.
function seatCodeFromQr(text) {
  const value = String(text || "").trim();
  if (/^[A-Za-z]{2}-\d{1,4}$/.test(value)) return value.toUpperCase();
  try {
    const seat = new URL(value).searchParams.get("seat");
    return seat && /^[A-Za-z]{2}-\d{1,4}$/.test(seat) ? seat.toUpperCase() : null;
  } catch {
    return null;
  }
}

async function startSeatScanner() {
  if (scanner.stream || scanner.starting) return;
  scanner.starting = true;
  scanner.error = "";
  render();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: "NoCameraAccess" });
    await loadQrDecoder();
    scanner.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
  } catch (error) {
    scanner.error = error.name === "NotAllowedError"
      ? "Camera permission was blocked. Allow the camera for this site, or use Take a photo below."
      : error.name === "NoCameraAccess"
        ? "This browser cannot open the camera live on this address. Use Take a photo below, or type the seat code."
        : error.name === "NotFoundError"
          ? "No camera was found on this device. Type the seat code below instead."
          : error.message || "Could not open the camera. Use Take a photo below, or type the seat code.";
  } finally {
    scanner.starting = false;
  }
  render();
}

function stopSeatScanner() {
  clearTimeout(scanner.timer);
  scanner.timer = null;
  scanner.stream?.getTracks().forEach((track) => track.stop());
  scanner.stream = null;
}

// After every render: connect the camera to the page's video, and stop it when the scanner is no longer showing.
function mountSeatScanner() {
  const video = document.querySelector("#scan-video");
  if (!video) return stopSeatScanner();
  if (!scanner.stream) return;
  video.srcObject = scanner.stream;
  video.play().catch(() => {});
  clearTimeout(scanner.timer);
  scanner.timer = setTimeout(scanFrame, 250);
}

const decodeCanvas = document.createElement("canvas");
function decodeImage(source, width, height) {
  const scale = Math.min(1, 1000 / Math.max(width, height));
  decodeCanvas.width = Math.round(width * scale);
  decodeCanvas.height = Math.round(height * scale);
  const context = decodeCanvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(source, 0, 0, decodeCanvas.width, decodeCanvas.height);
  const image = context.getImageData(0, 0, decodeCanvas.width, decodeCanvas.height);
  return window.jsQR(image.data, image.width, image.height)?.data || null;
}

async function scanFrame() {
  const video = document.querySelector("#scan-video");
  if (!video || !scanner.stream) return;
  if (video.readyState >= 2 && video.videoWidth) {
    const text = decodeImage(video, video.videoWidth, video.videoHeight);
    const code = text && seatCodeFromQr(text);
    if (code) {
      await openSeatScan(code);
      return render();
    }
    const hint = document.querySelector("#scan-hint");
    if (text && hint) hint.textContent = "That QR code is not a library seat code. Point the camera at the code on your seat.";
  }
  scanner.timer = setTimeout(scanFrame, 250);
}

// Works on any address, including where the browser refuses a live camera: the phone's camera app takes the picture.
async function scanPhoto(file) {
  if (!file) return;
  try {
    await loadQrDecoder();
    const bitmap = await createImageBitmap(file);
    const text = decodeImage(bitmap, bitmap.width, bitmap.height);
    bitmap.close();
    const code = text && seatCodeFromQr(text);
    if (!code) throw new Error(text ? "That QR code is not a library seat code." : "No QR code found in that photo. Hold the phone closer and try again.");
    await openSeatScan(code);
    render();
  } catch (error) {
    toast(error.message, "info");
  }
}

function scannerPage() {
  const live = Boolean(scanner.stream);
  return `${header("Seat QR code", "Scan the code on your seat", "Check in when you arrive, say you are back after stepping away, or check out when you leave.")}<section class="panel scan-panel">${live ? `<div class="scan-viewfinder"><video id="scan-video" autoplay muted playsinline></video><span class="scan-frame"></span></div><p class="scan-message" id="scan-hint">Point the camera at the QR code on your seat.</p><button class="secondary-button" data-action="scan-again">${icon("x")}Stop camera</button>` : `<div class="scan-icon">${icon("qr")}</div>${scanner.error ? note("alert", "Camera not available", `<p>${esc(scanner.error)}</p>`, "warning") : ""}<div class="scan-actions"><button class="primary-button gold large" data-action="scan-start" ${scanner.starting ? "disabled" : ""}>${icon("camera")}${scanner.starting ? "Opening the camera…" : "Open camera to scan"}</button><label class="secondary-button large scan-photo">${icon("camera")}Take a photo of the code<input id="scan-photo" type="file" accept="image/*" capture="environment" hidden /></label></div>`}<form id="scan-code-form" class="scan-code-form"><label>Or type the seat code<input name="code" required maxlength="16" autocomplete="off" placeholder="e.g. GF-012" /></label><button class="secondary-button" type="submit">Open seat</button></form><p class="muted-text small-print">To keep check-in fair, the seat camera must see you at the seat — or, where there is no camera, your phone must be on the library Wi-Fi. You can always check in at the reception desk instead.</p></section>`;
}

const SCAN_BUTTONS = {
  checkin: ["primary-button gold large", "check", "Check in"],
  back: ["primary-button large", "user", "I'm back at my seat"],
  checkout: ["secondary-button large", "logout", "Check out and leave"],
};
function scanPage() {
  if (!state.scan) return scannerPage();
  const scan = state.scan;
  const data = scan.data;
  const body = scan.error
    ? `<p>${esc(scan.error)}</p>`
    : !data
      ? "<p>Loading…</p>"
      : `${data.takenBy ? `<div class="scan-taken">${icon(data.takenBy.who === "student" ? "user" : "users")}<strong>Booked by ${data.takenBy.who === "student" ? "another student" : "a lecturer"}</strong><span>${data.takenBy.status === "active" ? `In use until ${esc(data.takenBy.endsAt)}` : `Reserved from ${esc(data.takenBy.startsAt)}`}</span></div>` : ""}<p class="scan-message">${esc(data.message)}</p>${data.away ? `<div class="note warning">${icon("clock")}<div><strong>Away for ${data.away.minutes} min</strong>Allowed right now: ${data.away.allowance} min (shorter when other students are waiting for this seat).</div></div>` : ""}<div class="scan-actions">${data.actions.map((action) => `<button class="${SCAN_BUTTONS[action][0]}" data-action="scan-do" data-scan="${action}">${icon(SCAN_BUTTONS[action][1])}${SCAN_BUTTONS[action][2]}</button>`).join("")}${data.actions.length ? "" : `<button class="primary-button" data-view="seats">${icon("map")}Open floor plans</button>`}<button class="text-button" data-action="scan-again">Scan another seat</button></div>`;
  const seat = data?.seat;
  return `${header("Seat QR code", seat ? `Seat ${esc(seat.code)}` : `Seat ${esc(scan.code || "")}`, seat ? `${floorLabel(seat.floor)}${seat.zone ? ` · ${esc(seat.zone)}` : ""}` : "Scanned at the seat.")}<section class="panel scan-panel"><div class="scan-icon">${icon("qr")}</div>${body}<p class="muted-text small-print">To keep check-in fair, the seat camera must see you at the seat — or, where there is no camera, your phone must be on the library Wi-Fi. You can always check in at the reception desk instead.</p></section>`;
}

async function doScan(action) {
  const result = await api(`/bookings/scan/${encodeURIComponent(state.scan.code)}`, { method: "POST", body: JSON.stringify({ action }) });
  toast(result.message);
  state.scan.data = await api(`/bookings/scan/${encodeURIComponent(state.scan.code)}`).catch(() => state.scan.data);
}

// ---------- Printable QR codes (administrators) ----------
async function loadQrSheet() {
  const floor = state.qrFloor || 1;
  state.qrSheet = (await api(`/admin/seats/qr?floor=${floor}`)).seats;
}
function qrPage() {
  const floor = state.qrFloor || 1;
  const seats = state.qrSheet || [];
  const tabs = [1, 2].map((value) => `<button class="${value === floor ? "active" : ""}" data-action="qr-floor" data-id="${value}">${floorLabel(value)}</button>`).join("");
  return `${header("Seat QR codes", "Print QR codes for the seats", "Stick one code on each seat. Students scan it to check in, say they are back, or check out. Codes open this website at that seat.", `<div class="segmented">${tabs}</div><button class="primary-button" data-action="print-qr">${icon("check")}Print</button>`)}${seats.length ? `<section class="qr-sheet">${seats.map((seat) => `<article class="qr-card"><div class="qr-code">${seat.svg}</div><strong>${esc(seat.code)}</strong><small>${floorLabel(seat.floor)}${seat.zone ? ` · ${esc(seat.zone)}` : ""}</small><span>Scan to check in · I'm back · check out</span></article>`).join("")}</section>` : `<section class="panel">${emptyState("qr", "Loading QR codes", "One code is created for every seat on this floor.")}</section>`}`;
}
