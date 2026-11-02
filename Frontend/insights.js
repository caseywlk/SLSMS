// Reports dashboard for staff (charts drawn here as SVG/CSS, plus written suggestions from the server),
// and data-driven hints for students: suggested seats, map colouring by rating or popularity, seat details on the focus timer.
// Uses the shared helpers and state from app.js.

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const CHART_COLOURS = ["var(--green-600)", "var(--gold-600)", "var(--blue)", "var(--red)", "var(--green-200)", "var(--ink-3)"];
const INSIGHT_TONES = { action: ["alert", "Worth acting on"], good: ["check", "Going well"], info: ["info", "Good to know"] };
const pct = (value) => (value === null || value === undefined ? "—" : `${Math.round(value * 100)}%`);
const hourText = (hour) => `${String(hour).padStart(2, "0")}:00`;

// ---------- Charts ----------
function dailyChart(daily) {
  if (!daily.length) return emptyState("chart", "No bookings in this period", "Daily totals appear once students start booking.");
  const max = Math.max(1, ...daily.map((day) => day.total));
  const width = 600;
  const height = 160;
  const step = width / daily.length;
  const bar = Math.max(2, step * 0.7);
  const bars = daily
    .map((day, index) => {
      const x = index * step + (step - bar) / 2;
      const total = (day.total / max) * (height - 20);
      const missed = (day.noShows / max) * (height - 20);
      return `<g><title>${day.day}: ${day.total} bookings, ${day.noShows} no-shows</title><rect x="${x}" y="${height - total}" width="${bar}" height="${total}" rx="2" fill="var(--green-600)"/><rect x="${x}" y="${height - missed}" width="${bar}" height="${missed}" rx="2" fill="var(--red)"/></g>`;
    })
    .join("");
  const first = daily[0].day.slice(5);
  const last = daily[daily.length - 1].day.slice(5);
  return `<svg class="chart-svg" viewBox="0 0 ${width} ${height + 18}" role="img" aria-label="Bookings per day">${bars}<text x="0" y="${height + 14}" class="chart-label">${first}</text><text x="${width}" y="${height + 14}" text-anchor="end" class="chart-label">${last}</text></svg><div class="chart-key"><span><i style="background:var(--green-600)"></i>Bookings</span><span><i style="background:var(--red)"></i>No-shows</span></div>`;
}

function heatmapChart(cells) {
  if (!cells.length) return emptyState("chart", "No check-ins yet", "The busiest days and hours appear here once students check in.");
  const open = Number(String(rules().libraryOpen || "07:00").slice(0, 2));
  const closeHour = Number(String(rules().libraryClose || "22:00").slice(0, 2));
  const close = closeHour <= open ? 23 : closeHour;
  const hours = Array.from({ length: Math.max(1, close - open + 1) }, (_, index) => open + index);
  const max = Math.max(1, ...cells.map((cell) => cell.count));
  const count = (day, hour) => cells.find((cell) => cell.day === day && cell.hour === hour)?.count || 0;
  const rows = [1, 2, 3, 4, 5, 6, 0]
    .map((day) => `<span class="heat-day">${DAY_NAMES[day]}</span>${hours.map((hour) => { const value = count(day, hour); return `<i class="heat-cell" style="--heat:${value / max}" title="${DAY_NAMES[day]} ${hourText(hour)}: ${value} check-ins"></i>`; }).join("")}`)
    .join("");
  return `<div class="heatmap" style="--hours:${hours.length}"><span></span>${hours.map((hour) => `<span class="heat-hour">${hour % 2 === 0 ? hour : ""}</span>`).join("")}${rows}</div><div class="chart-key"><span>Fewer</span><i class="heat-scale"></i><span>More check-ins</span></div>`;
}

function hourBars(hours) {
  if (!hours.length) return "";
  const max = Math.max(1, ...hours.map((item) => item.total));
  return `<div class="report-bars">${hours.map((item) => `<div><span>${item.total}</span><i style="height:${Math.max(4, (item.total / max) * 100)}%"></i><strong>${hourText(item.hour)}</strong></div>`).join("")}</div>`;
}

function donutChart(tags) {
  if (!tags.length) return emptyState("star", "No ratings with tags yet", "When students rate their seats, the things they value appear here.");
  const total = tags.reduce((sum, tag) => sum + tag.count, 0);
  const circumference = 2 * Math.PI * 42;
  let offset = 0;
  const slices = tags
    .slice(0, 6)
    .map((tag, index) => {
      const length = (tag.count / total) * circumference;
      const slice = `<circle cx="60" cy="60" r="42" fill="none" stroke="${CHART_COLOURS[index]}" stroke-width="20" stroke-dasharray="${length} ${circumference - length}" stroke-dashoffset="${-offset}" transform="rotate(-90 60 60)"><title>${esc(tag.tag)}: ${tag.count}</title></circle>`;
      offset += length;
      return slice;
    })
    .join("");
  return `<div class="donut"><svg viewBox="0 0 120 120" role="img" aria-label="Feedback tags">${slices}<text x="60" y="58" text-anchor="middle" class="donut-total">${total}</text><text x="60" y="74" text-anchor="middle" class="chart-label">tags</text></svg><ul class="donut-legend">${tags.slice(0, 6).map((tag, index) => `<li><i style="background:${CHART_COLOURS[index]}"></i>${esc(tag.tag)}<strong>${pct(tag.count / total)}</strong></li>`).join("")}</ul></div>`;
}

function zoneBars(zones) {
  if (!zones.length) return "";
  const max = Math.max(0.01, ...zones.map((zone) => zone.usesPerSeat));
  const shown = zones.slice(0, 8);
  const rest = zones.length - shown.length;
  return `<ul class="zone-bars">${shown.map((zone) => `<li><span><strong>${esc(zone.zone)}</strong><small>${floorLabel(zone.floor)} · ${zone.seats} seats${zone.avgRating ? ` · ★ ${zone.avgRating}` : ""}</small></span><span class="zone-track"><i style="width:${(zone.usesPerSeat / max) * 100}%"></i></span><em>${zone.usesPerSeat}</em></li>`).join("")}</ul><p class="chart-note">Sessions per seat in each area — fair to compare areas of different sizes.${rest > 0 ? ` Showing the 8 busiest of ${zones.length} areas; the quietest is ${esc(zones[zones.length - 1].zone)} (${zones[zones.length - 1].usesPerSeat}).` : ""}</p>`;
}

function seatList(seats, empty) {
  if (!seats.length) return `<p class="empty-result">${empty}</p>`;
  return `<ol class="seat-rank-list">${seats.map((seat) => `<li><button class="text-button" data-action="open-seat" data-id="${seat.id}">${esc(seat.code)}</button><span>${esc(seat.zone || floorLabel(seat.floor))}</span><strong>★ ${seat.avgRating}</strong><small>${seat.ratings} ${seat.ratings === 1 ? "rating" : "ratings"}${seat.returnRate !== null ? ` · ${pct(seat.returnRate)} would return` : ""}</small></li>`).join("")}</ol>`;
}

function insightsPanel(insights) {
  return `<section class="panel insights-panel"><div class="panel-head"><div><h2>${icon("spark")}Suggestions from your data</h2><p>Written from simple rules applied to the bookings, ratings and camera checks below. Each shows the numbers it is based on — nothing changes unless you decide to change it.</p></div></div>${insights.length ? `<ul class="insight-list">${insights.map((item) => `<li class="insight ${item.tone}"><span class="insight-icon">${icon(INSIGHT_TONES[item.tone][0])}</span><div><small>${INSIGHT_TONES[item.tone][1]}</small><strong>${esc(item.title)}</strong><p>${esc(item.text)}</p><em>Based on: ${esc(item.basis)}</em></div></li>`).join("")}</ul>` : `<div class="empty-inline">${icon("check")}<p>No suggestions right now.</p></div>`}</section>`;
}

function reportsPage() {
  const report = state.reports;
  const days = state.reportDays || 30;
  const periods = [7, 30, 90].map((value) => `<button class="${value === days ? "active" : ""}" data-action="report-days" data-id="${value}">${value} days</button>`).join("");
  if (!report?.insights) return `${header("Reports", "Library decisions", "Loading…", `<div class="segmented">${periods}</div>`)}`;
  const s = report.summary;
  const checkins = s.qrCheckins + s.deskCheckins;
  return `${header("Reports", "Library decisions", `How the library was used in the last ${days} days, and what the data suggests.`, `<div class="segmented">${periods}</div>`)}${stats([
    ["Bookings", s.totalBookings, `${s.students} different students`, "green", "calendar"],
    ["No-show rate", pct(s.noShowRate), `${s.noShows} reservations not claimed`, "red", "x"],
    ["Average session", s.avgSessionMinutes === null ? "—" : formatMinutes(s.avgSessionMinutes), `${s.extendedSessions} extended · ${s.seatMoves} seat moves`, "gold", "clock"],
    ["QR check-ins", checkins ? pct(s.qrCheckins / checkins) : "—", `${s.awayCheckouts} ended for being away · ${s.restored} restored`, "blue", "qr"],
  ])}${insightsPanel(report.insights)}<div class="report-grid"><section class="panel"><div class="panel-head"><div><h2>Bookings per day</h2><p>Red shows reservations that were never claimed.</p></div></div>${dailyChart(report.daily)}</section><section class="panel"><div class="panel-head"><div><h2>Busiest days and hours</h2><p>When students check in. Darker means busier.</p></div></div>${heatmapChart(report.heatmap)}</section><section class="panel"><div class="panel-head"><div><h2>Most loved seats</h2><p>Highest average rating.</p></div></div>${seatList(report.lovedSeats, "No ratings yet.")}</section><section class="panel"><div class="panel-head"><div><h2>Least loved seats</h2><p>Lowest average rating — worth checking.</p></div></div>${seatList(report.leastLovedSeats, "No low ratings.")}${report.unusedSeats.length ? `<p class="chart-note">${report.unusedSeats.length} seats were not used at all${report.unusedSeats.length <= 12 ? `: ${report.unusedSeats.map(esc).join(", ")}` : ""}.</p>` : ""}</section><section class="panel"><div class="panel-head"><div><h2>What students value</h2><p>Tags chosen when rating a seat.</p></div></div>${donutChart(report.tags)}</section><section class="panel"><div class="panel-head"><div><h2>Area popularity</h2><p>Which parts of the library are used most.</p></div></div>${zoneBars(report.zones)}</section><section class="panel report-wide"><div class="panel-head"><div><h2>Check-ins by hour</h2><p>All days in the period.</p></div></div>${hourBars(report.hours) || emptyState("chart", "No check-ins yet", "Hourly demand appears once students check in.")}</section><section class="panel report-wide"><div class="panel-head"><div><h2>Camera checks</h2><p>Seats watched by cameras and sessions ended because the student was away.</p></div></div><div class="camera-facts"><span><strong>${s.camerasCovering}</strong>seats covered by ${s.cameras} ${s.cameras === 1 ? "camera" : "cameras"}</span><span><strong>${s.awayCheckouts}</strong>sessions ended (student away)</span><span><strong>${s.restored}</strong>restored by reception</span><span><strong>${s.turnedAway}</strong>students turned away (seat taken)</span></div></section></div>`;
}

// ---------- Students ----------
// Free seats worth suggesting now: well rated first, then the ones allowing the longest sessions.
function suggestedSeats(limit = 3) {
  return state.seats
    .filter((seat) => displaySeatStatus(seat) === "available")
    .map((seat) => ({ seat, score: (seat.ratingCount ? Number(seat.avgRating) : 3) + Math.min(1, (seat.ratingCount || 0) / 5) * 0.5 + (Number(seat.maxSessionMinutes) || 0) / 240 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.seat);
}

function seatReasons(seat) {
  const reasons = [];
  if (seat.ratingCount) reasons.push(`★ ${Number(seat.avgRating).toFixed(1)} from ${seat.ratingCount} ${seat.ratingCount === 1 ? "rating" : "ratings"}`);
  if (seat.maxSessionMinutes) reasons.push(`up to ${formatMinutes(seat.maxSessionMinutes)}`);
  if (Number(seat.socket)) reasons.push("socket");
  if (seat.type === "computer") reasons.push("computer");
  return reasons;
}

function quietTimeHint() {
  const demand = state.demand;
  if (!demand?.hours?.some((hour) => hour.demand > 0)) return "";
  const later = demand.hours.filter((hour) => hour.seats > 0 && hour.hour > demand.currentHour);
  if (!later.length) return "";
  const quiet = [...later].sort((a, b) => a.demand - b.demand)[0];
  const busy = [...later].sort((a, b) => b.demand - a.demand)[0];
  return `<p class="suggest-hint">${icon("clock")}Later today it is usually quietest around <strong>${hourText(quiet.hour)}</strong>${busy.demand >= 0.5 ? ` and busiest around <strong>${hourText(busy.hour)}</strong>` : ""}.</p>`;
}

function suggestionsCard() {
  if (activeBooking()) return "";
  const seats = suggestedSeats();
  if (!seats.length) return "";
  return `<section class="panel suggest-panel"><div class="panel-head"><div><h2>${icon("spark")}Suggested for you right now</h2><p>Free seats that students rate well and that allow longer sessions at this time.</p></div></div><div class="suggest-seats">${seats.map((seat) => `<button class="suggest-seat" data-action="open-seat" data-id="${seat.id}"><span class="seat-chip available">${esc(seat.code.split("-")[1])}</span><span><strong>${esc(seat.code)}</strong><small>${floorLabel(seat.floor)}${seat.zone ? ` · ${esc(seat.zone)}` : ""}</small><em>${seatReasons(seat).map(esc).join(" · ")}</em></span>${icon("chevron")}</button>`).join("")}</div>${quietTimeHint()}</section>`;
}

// Floor plan colouring: live status (default), student rating, or how wanted the seat is now.
const MAP_COLOURS = [["status", "Live status"], ["rating", "Rating"], ["popularity", "Popularity"]];
function mapColourToggle() {
  const hasRatings = state.seats.some((seat) => seat.ratingCount > 0);
  if (!hasRatings && !state.demandReady) return "";
  return `<div class="segmented map-colour" aria-label="Colour seats by">${MAP_COLOURS.map(([mode, label]) => `<button class="${(state.mapColour || "status") === mode ? "active" : ""}" data-action="map-colour" data-id="${mode}">${label}</button>`).join("")}</div>`;
}
function seatHeat(seat) {
  const mode = state.mapColour || "status";
  if (mode === "rating") return seat.ratingCount ? Math.min(5, Math.max(1, Math.round(Number(seat.avgRating)))) : 0;
  if (mode === "popularity") return seat.popularityScore === null || seat.popularityScore === undefined || !state.demandReady ? 0 : Math.min(5, 1 + Math.floor(Number(seat.popularityScore) * 5));
  return null;
}
function heatLegend() {
  const mode = state.mapColour || "status";
  if (mode === "status") return "";
  const [low, high] = mode === "rating" ? ["Rated low", "Rated high"] : ["Rarely wanted", "Most wanted now"];
  return `<div class="legend heat-legend"><span><i class="heat-0"></i>${mode === "rating" ? "Not rated yet" : "No history yet"}</span><span>${low}</span>${[1, 2, 3, 4, 5].map((level) => `<i class="heat-${level}"></i>`).join("")}<span>${high}</span></div>`;
}

// Details of the student's current seat for the focus timer page.
function focusSeatInfo(booking) {
  const seat = state.seats.find((item) => Number(item.id) === Number(booking.seatId));
  if (!seat) return "";
  const facts = [
    [icon("map"), `${floorLabel(seat.floor)}${seat.zone ? ` · ${esc(seat.zone)}` : ""}`],
    [icon("clock"), `Session ends ${formatDate(booking.sessionEnd)}`],
    seat.ratingCount ? [icon("star"), `★ ${Number(seat.avgRating).toFixed(1)} from ${seat.ratingCount} ${seat.ratingCount === 1 ? "rating" : "ratings"}`] : null,
    [icon("chart"), esc(fairShareText(seat))],
    [icon("qr"), "Stepping away? Scan the seat's QR code when you come back."],
  ].filter(Boolean);
  return `<ul class="focus-seat">${facts.map(([symbol, text]) => `<li>${symbol}<span>${text}</span></li>`).join("")}</ul>`;
}
