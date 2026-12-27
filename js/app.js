// Dwaalspoor – hoofdlogica.
import * as G from "./geo.js";
import { parseGPX, toGPX, slug } from "./gpx.js";
import { store, uid } from "./store.js";
import * as S from "./services.js";
import { generate, analyse, cellSet, similarity, score as scoreRoute } from "./generator.js";

const CFG = window.WANDELVRIJ_CONFIG;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&#39;", '"': "&quot;" }[c]));

// ------------------------------------------------------------------ toast
let toastTimer;
function toast(msg, ms = 3200) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), ms);
}

// ------------------------------------------------------------------ kaart
const map = L.map("map", { zoomControl: false, attributionControl: true, tap: true, rotate: true, bearing: 0, touchRotate: false, shiftKeyRotate: false, rotateControl: false })
  .setView([CFG.startView.lat, CFG.startView.lon], CFG.startView.zoom);
map.attributionControl.setPrefix(false);
map.attributionControl.setPosition("topleft");

const baseLayers = {};
if (!CFG.baseLayers.some((b) => b.id === "dwaal")) CFG.baseLayers.splice(1, 0, { id: "dwaal", name: "Dwaalspoor (zachte kleuren)", url: CFG.baseLayers[0].url, maxZoom: 19, className: "tiles-dwaal", attribution: CFG.baseLayers[0].attribution });
for (const b of CFG.baseLayers) {
  baseLayers[b.id] = L.tileLayer(b.url, { className: b.className, maxZoom: b.maxZoom, subdomains: b.subdomains || "abc", attribution: b.attribution, crossOrigin: true });
}
const trails = L.tileLayer(CFG.trailsOverlay.url, { ...CFG.trailsOverlay, crossOrigin: true });
let currentBase = "osm";

const routeLayer = L.layerGroup().addTo(map);   // geselecteerde route
const listLayer = L.layerGroup().addTo(map);    // markers van zoekresultaten
const planLayer = L.layerGroup().addTo(map);    // planner
const trackLayer = L.layerGroup().addTo(map);   // opgenomen spoor
const nodeLayer = L.layerGroup();               // knooppunten

async function initLayers() {
  const saved = (await store.getKV("base").catch(() => null)) || "osm";
  const trailsOn = (await store.getKV("trails").catch(() => null)) ?? true;
  setBase(baseLayers[saved] ? saved : "osm");
  $("chkTrails").checked = trailsOn;
  if (trailsOn) trails.addTo(map);
  $("layerList").innerHTML = CFG.baseLayers
    .map((b) => `<label class="check"><input type="radio" name="base" value="${b.id}" ${b.id === currentBase ? "checked" : ""}> ${esc(b.name)}</label>`)
    .join("");
  $("layerList").addEventListener("change", (e) => { setBase(e.target.value); store.setKV("base", e.target.value); });
  $("chkTrails").addEventListener("change", (e) => {
    e.target.checked ? trails.addTo(map) : map.removeLayer(trails);
    store.setKV("trails", e.target.checked);
  });
}
function setBase(id) {
  Object.values(baseLayers).forEach((l) => map.removeLayer(l));
  baseLayers[id].addTo(map);
  baseLayers[id].bringToBack();
  currentBase = id;
}
$("btnLayers").onclick = () => $("layerMenu").classList.toggle("hidden");
map.on("click", () => $("layerMenu").classList.add("hidden"));

// ------------------------------------------------------------------ eigen positie
const me = { pos: null, acc: null, heading: null, marker: null, circle: null, watch: null };
const meIcon = () => L.divIcon({ className: "me", html: '<div class="me-dot"><i class="me-arrow"></i></div>', iconSize: [26, 26], iconAnchor: [13, 13] });

function updateMe(p) {
  me.pos = [p.coords.latitude, p.coords.longitude, p.coords.altitude ?? undefined];
  me.acc = p.coords.accuracy;
  if (p.coords.heading != null && !Number.isNaN(p.coords.heading) && (p.coords.speed || 0) > 0.5) setHeading(p.coords.heading);
  if (!me.marker) {
    me.circle = L.circle(me.pos, { radius: me.acc, className: "acc", interactive: false }).addTo(map);
    me.marker = L.marker(me.pos, { icon: meIcon(), interactive: false, zIndexOffset: 1000 }).addTo(map);
  } else {
    me.marker.setLatLng(me.pos);
    me.circle.setLatLng(me.pos).setRadius(me.acc);
  }
}
function setHeading(h) {
  me.heading = h;
  const el = me.marker && me.marker.getElement();
  if (el) { el.classList.add("has-heading"); el.querySelector(".me-arrow").style.transform = `rotate(${h}deg)`; }
}

function startWatch() {
  if (me.watch != null || !("geolocation" in navigator)) return;
  me.watch = navigator.geolocation.watchPosition(
    (p) => { updateMe(p); tracker.onFix(p); },
    (err) => {
      if (err.code === 1) toast("Geef Dwaalspoor toegang tot je locatie (Instellingen › Privacy › Locatievoorzieningen).", 6000);
      else toast("GPS-signaal zoeken…");
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 }
  );
}

$("btnLocate").onclick = () => {
  startWatch();
  if (me.pos) map.setView(me.pos, Math.max(map.getZoom(), 15));
  else {
    toast("Locatie bepalen…");
    navigator.geolocation?.getCurrentPosition(
      (p) => { updateMe(p); map.setView(me.pos, 15); },
      () => toast("Locatie niet beschikbaar."),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  }
};

// ------------------------------------------------------------------ onderblad
const sheet = $("sheet");
const SIZES = ["min", "mid", "max"];
function setSheet(size) {
  sheet.dataset.size = size; hidePeek();
  if (size !== "min" || document.body.classList.contains("drawing") || tracker.active) return;
  if (current) showPeek(false); else if (gen.list.length) showPeek(true);
}
let peekGen = false;
function hidePeek() { $("peek")?.classList.add("hidden"); document.body.classList.remove("peeking"); }
function showPeek(isGen) {
  peekGen = isGen;
  const v = isGen ? gen.list[gen.sel] : null;
  const dist = isGen ? v.stats.length : current.distance, up = isGen ? v.stats.up : current.up;
  $("peekName").textContent = isGen ? `Route ${gen.sel + 1} van ${gen.list.length}` : current.name;
  $("peekMeta").textContent = `${G.km(dist)} km · ${G.duration(G.estimate(dist, up || 0, CFG))}${up ? ` · ↑ ${up} m` : ""}${isGen && v.stats.unpaved != null ? ` · ${pct(v.stats.unpaved)} onverhard` : ""}`;
  $("peekPrev").hidden = $("peekNext").hidden = (isGen ? gen.list.length : siblings().length) < 2;
  $("peek").classList.remove("hidden"); document.body.classList.add("peeking");
  const c = isGen ? v.coords : current.coords;
  if (c?.length > 1) map.fitBounds(G.bounds(c), { padding: [30, 30], paddingBottomRight: [30, 190], maxZoom: 17 });
}
const siblings = () => { const l = results.filter(passes); return l.includes(current) ? l : []; };
function stepGen(d) {
  if (!peekGen) { const l = siblings(); if (l.length > 1) openDetail(l[(l.indexOf(current) + d + l.length) % l.length]); return; }
  if (gen.list.length < 2) return;
  gen.sel = (gen.sel + d + gen.list.length) % gen.list.length;
  renderGen(true);
}
$("peekPrev").onclick = () => stepGen(-1);
$("peekNext").onclick = () => stepGen(1);
let swipeX = null;
$("peek").addEventListener("touchstart", (e) => { swipeX = e.touches[0].clientX; }, { passive: true });
$("peek").addEventListener("touchend", (e) => {
  const dx = e.changedTouches[0].clientX - swipeX;
  if (Math.abs(dx) > 50) stepGen(dx < 0 ? 1 : -1);
}, { passive: true });
$("peekBack").onclick = () => setSheet(activeTab === "plan" && planMode === "draw" ? "min" : "max");
$("peekInfo").onclick = async () => { if (peekGen) await openGenerated(); openModal("detail"); };
$("peekStart").onclick = async () => {
  if (peekGen) await openGenerated();
  hidePeek();
  if (current) tracker.start(current);
};
$("homeBar").onclick = () => setSheet("max");
$("backMap").onclick = () => {
  sheet.classList.add("closing");
  setTimeout(() => { sheet.classList.remove("closing"); setSheet("min"); }, 380);
};
$("btnNear").onclick = () => {
  $("busy").classList.remove("hidden");
  navigator.geolocation.getCurrentPosition((p) => {
    $("busy").classList.add("hidden");
    map.setView([p.coords.latitude, p.coords.longitude], 13, { animate: false });
    searchArea();
  }, () => { $("busy").classList.add("hidden"); toast("Locatie niet beschikbaar."); }, { timeout: 10000, enableHighAccuracy: true });
};
(() => {
  let y0 = null, size0;
  const grip = $("grip");
  grip.addEventListener("pointerdown", (e) => { y0 = e.clientY; size0 = sheet.dataset.size; grip.setPointerCapture(e.pointerId); });
  grip.addEventListener("pointerup", (e) => {
    if (y0 == null) return;
    const dy = e.clientY - y0;
    let i = SIZES.indexOf(size0);
    if (Math.abs(dy) < 8) i = (i + 1) % 3; // tik = volgende grootte
    else i = Math.max(0, Math.min(2, i + (dy < 0 ? 1 : -1)));
    setSheet(SIZES[i]);
    y0 = null;
  });
})();

let activeTab = "plan";
document.querySelectorAll(".tabs button").forEach((b) => {
  b.onclick = () => {
    activeTab = b.dataset.tab;
    document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("hidden", p.id !== "tab-" + activeTab));
    document.body.classList.toggle("drawing", activeTab === "plan" && planMode === "draw");
    if (sheet.dataset.size === "min") setSheet("mid");
    if (activeTab === "mine") renderMine();
    if (activeTab === "plan" && planMode === "draw") { toast("Tik op de kaart om je route te tekenen."); setSheet("min"); }
    if (activeTab === "plan" && planMode === "auto") setSheet("max");
  };
});

// ------------------------------------------------------------------ dialogen
function openModal(id) { $(id).classList.remove("hidden"); }
function closeModal(id) { $(id).classList.add("hidden"); }
document.querySelectorAll(".modal").forEach((m) => {
  m.addEventListener("click", (e) => { if (e.target === m || e.target.closest("[data-close]")) closeModal(m.id); });
});

// ------------------------------------------------------------------ ontdekken
let results = [];
let filter = "all";
let community = [];
S.communityIndex().then((c) => { community = c; });

$("filterChips").addEventListener("click", (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  filter = b.dataset.f;
  document.querySelectorAll("#filterChips .chip").forEach((x) => x.classList.toggle("on", x === b));
  renderResults();
});

$("btnSearchArea").onclick = searchArea;
async function searchArea() {
  if (map.getZoom() < 9) { toast("Zoom wat verder in om routes te zoeken."); return; }
  clearForSearch();
  const b = map.getBounds();
  $("btnSearchArea").disabled = true;
  $("discoverHint").textContent = "";
  const inView = community.filter((r) => r.start && b.contains(L.latLng(r.start[0], r.start[1])));
  try {
    const osm = await S.findOsmRoutes(b);
    results = [...inView, ...osm];
    $("discoverHint").textContent = results.length ? `${results.length} routes` : "Geen routes";
  } catch (e) {
    results = inView;
    $("discoverHint").textContent = "OpenStreetMap is even niet bereikbaar. Probeer straks opnieuw.";
  } finally {
    $("btnSearchArea").disabled = false;
  }
  renderResults();
  if (sheet.dataset.size === "min") setSheet("mid");
}

function passes(r) {
  const d = r.distance;
  switch (filter) {
    case "short": return d != null && d < 8000;
    case "mid": return d != null && d >= 8000 && d <= 15000;
    case "long": return d != null && d > 15000;
    case "loop": return !!r.loop;
    case "community": return r.source === "community";
    default: return true;
  }
}

function routeItem(r) {
  const meta = [
    r.distance != null ? `${G.km(r.distance)} km` : "",
    r.up ? `↑ ${r.up} m` : "",
    r.loop ? "lus" : "",
    r.network || "",
    r.source === "community" ? "gemeenschap" : r.source === "osm" ? "OpenStreetMap" : ""
  ].filter(Boolean).join(" · ");
  const sw = r.color ? `<i class="sw" style="background:${esc(r.color)}"></i>` : '<i class="sw"></i>';
  return `<li><button class="item" data-id="${esc(r.id)}">${sw}<span><b>${esc(r.name)}</b><small>${esc(meta)}</small></span></button><button class="del-x" data-del="${esc(r.id)}" aria-label="Verwijderen"><svg class="ic" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg></button></li>`;
}

function renderResults() {
  const list = results.filter(passes);
  const near = me.pos ? (r) => (r.center || r.start ? G.haversine(me.pos, r.center || r.start) : 1e9) : () => 0;
  list.sort((a, b) => near(a) - near(b));
  $("routeList").innerHTML = list.map(routeItem).join("");
  listLayer.clearLayers();
  for (const r of list) {
    const c = r.start || r.center;
    if (!c) continue;
    L.circleMarker(c, { radius: 7, bubblingMouseEvents: false, className: "res-dot" + (r.source === "community" ? " com" : "") })
      .bindTooltip(r.name, { direction: "top" })
      .on("click", () => openDetail(r))
      .addTo(listLayer);
  }
}
$("routeList").addEventListener("click", (e) => {
  const b = e.target.closest(".item");
  if (b) openDetail(results.find((r) => r.id === b.dataset.id));
});

// Zoeken op routenaam én plaats
$("btnSearchPlace").onclick = searchText;
$("searchPlace").addEventListener("keydown", (e) => { if (e.key === "Enter") searchText(); });
let placeHit = null;
async function searchText() {
  const q = $("searchPlace").value.trim();
  if (q.length < 2) return;
  $("searchPlace").blur();
  $("busy").classList.remove("hidden");
  try {
    const [p] = await S.geocode(q);
    if (!p) { toast("Plaats niet gevonden."); return; }
    filter = "all";
    document.querySelectorAll("#filterChips .chip").forEach((x) => x.classList.toggle("on", x.dataset.f === "all"));
    map.setView([p.lat, p.lon], 12, { animate: false });
    await searchArea();
    setSheet("max");
  } catch { toast("Zoeken mislukt."); }
  finally { $("busy").classList.add("hidden"); }
}

// ------------------------------------------------------------------ routedetail
let current = null; // { ...route, coords }

function drawRoute(r, fit = true) {
  routeLayer.clearLayers();
  if (!r.coords || r.coords.length < 2) return;
  L.polyline(r.coords, { className: "route-casing", interactive: false }).addTo(routeLayer);
  L.polyline(r.coords, { className: "route-line", interactive: false }).addTo(routeLayer);
  L.circleMarker(r.coords[0], { radius: 8, className: "pt-start" }).bindTooltip("Start").addTo(routeLayer);
  if (!r.loop) L.circleMarker(r.coords[r.coords.length - 1], { radius: 8, className: "pt-end" }).bindTooltip("Einde").addTo(routeLayer);
  // Richtingspijltjes elke ~1 km
  const cum = G.cumulative(r.coords);
  let next = 1000;
  for (let i = 1; i < r.coords.length; i++) {
    if (cum[i] >= next) {
      const deg = G.bearing(r.coords[i - 1], r.coords[i]);
      L.marker(r.coords[i], { interactive: false, icon: L.divIcon({ className: "dir", html: `<i style="transform:rotate(${deg}deg)"></i>`, iconSize: [14, 14] }) }).addTo(routeLayer);
      next += 1000;
    }
  }
  if (fit) map.fitBounds(G.bounds(r.coords), { padding: [40, 40], paddingBottomRight: [30, 170] });
}

async function ensureCoords(r) {
  if (r.coords) return r;
  toast("Route laden…");
  if (r.source === "osm") r.coords = await S.loadOsmGeometry(r.osmId);
  else if (r.source === "community") r.coords = await S.loadCommunityRoute(r);
  if (!r.coords || r.coords.length < 2) throw new Error("Deze route heeft geen bruikbare lijn.");
  const sum = S.summarize(r.coords);
  r.distance = sum.distance;
  if (r.loop == null) r.loop = sum.loop;
  if (r.coords.some((c) => c[2] != null)) { r.up = sum.up; r.down = sum.down; }
  return r;
}

async function openDetail(r, opts = {}) {
  if (!r) return;
  $("busy").classList.toggle("hidden", !!r.coords);
  try { await ensureCoords(r).catch(() => ensureCoords(r)); } // één keer opnieuw proberen
  catch (e) { toast(e.message || "Route laden mislukt."); return; }
  finally { $("busy").classList.add("hidden"); }
  setSheet("min");
  current = r;
  drawRoute(r);
  $("dSource").textContent = { osm: "OpenStreetMap", community: "Gemeenschap", mine: "Mijn route", plan: "Gepland", hike: "Gewandeld", gen: "Automatisch gemaakt" }[r.source] || "";
  $("dTitle").textContent = r.name;
  $("dDesc").textContent = r.desc || "";
  fillDetailStats(r);
  $("dDelete").classList.toggle("hidden", !(r.source === "mine" || r.source === "hike"));
  $("dSave").classList.toggle("hidden", r.saved === true);
  showPeek(false);
  drawProfile(r);
}

function fillDetailStats(r) {
  $("dDist").textContent = G.km(r.distance);
  $("dUp").textContent = r.up != null ? r.up : "–";
  $("dTime").textContent = G.duration(G.estimate(r.distance, r.up || 0, CFG));
  $("dType").textContent = r.loop ? "Lus" : "Lijn";
}

async function drawProfile(r) {
  const svg = $("dElev"), label = $("dElevLabel");
  svg.innerHTML = "";
  let prof = r.profile;
  if (!prof) {
    if (r.coords.filter((c) => c[2] != null).length > r.coords.length * 0.8) prof = G.simplify(r.coords, 8);
    else {
      label.textContent = "Hoogteprofiel laden…";
      try { prof = await S.addElevation(r.coords); } catch { label.textContent = "Hoogteprofiel niet beschikbaar (offline?)."; return; }
    }
    r.profile = prof;
    const c = G.climb(prof, 2);
    if (r.up == null) { r.up = c.up; r.down = c.down; }
    if (current === r) fillDetailStats(r);
  }
  if (current !== r) return;
  const pts = prof.filter((p) => p[2] != null);
  if (pts.length < 2) { label.textContent = ""; return; }
  const cum = G.cumulative(pts);
  const W = 300, H = 70, total = cum[cum.length - 1] || 1;
  const els = pts.map((p) => p[2]);
  const lo = Math.min(...els), hi = Math.max(...els), span = Math.max(20, hi - lo);
  const xy = pts.map((p, i) => [(cum[i] / total) * W, H - 6 - ((p[2] - lo) / span) * (H - 12)]);
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = `<path class="area" d="M0,${H} ${xy.map((q) => `L${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(" ")} L${W},${H} Z"/><path class="ln" d="M${xy.map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(" L")}"/>`;
  label.textContent = `${Math.round(lo)} – ${Math.round(hi)} m boven zeeniveau`;
}

$("dReverse").onclick = () => {
  if (!current) return;
  current.coords = current.coords.slice().reverse();
  if (current.profile) current.profile = current.profile.slice().reverse();
  [current.up, current.down] = [current.down, current.up];
  fillDetailStats(current);
  drawRoute(current, false);
  drawProfile(current);
  toast("Richting omgedraaid.");
};

$("dStart").onclick = () => { if (current) { closeModal("detail"); tracker.start(current); } };

$("dSave").onclick = () => {
  if (!current) return;
  pendingSave = { ...current };
  $("sName").value = current.name || "";
  $("sDesc").value = current.desc || "";
  $("sMarked").value = current.marked || "";
  $("sTitle").textContent = "Route bewaren";
  openModal("saveDlg");
};

$("dDelete").onclick = async () => {
  if (!current) return;
  const btn = $("dDelete");
  if (!btn.dataset.armed) { btn.dataset.armed = "1"; btn.textContent = "Tik nogmaals om te verwijderen"; setTimeout(() => { delete btn.dataset.armed; btn.textContent = "Verwijder"; }, 3000); return; }
  delete btn.dataset.armed; btn.textContent = "Verwijder";
  await store.del(current.source === "hike" ? "hikes" : "routes", current.id);
  routeLayer.clearLayers();
  closeModal("detail");
  toast("Verwijderd.");
  renderMine();
};

function gpxFile(r) {
  const name = slug(r.name) + ".gpx";
  return new File([toGPX(r, r.times)], name, { type: "application/gpx+xml" });
}
function download(file) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
async function shareFile(file, title) {
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  download(file);
}
$("dShare").onclick = () => current && shareFile(gpxFile(current), current.name);

$("dContribute").onclick = () => {
  if (!current) return;
  const repo = CFG.githubRepo;
  const ready = repo && !repo.startsWith("JOUW-");
  $("cUpload").href = ready ? `https://github.com/${repo}/upload/${CFG.githubBranch}/routes` : "https://github.com";
  $("cNote").textContent = ready
    ? "Je hebt een (gratis) GitHub-account nodig. Een beheerder kijkt de route na voor ze live gaat."
    : "Let op: de beheerder van deze app heeft nog geen GitHub-repository ingesteld (js/config.js).";
  openModal("contribDlg");
};
$("cDownload").onclick = () => current && shareFile(gpxFile(current), current.name);

// ------------------------------------------------------------------ bewaren
let pendingSave = null;
$("saveForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!pendingSave) return;
  const r = {
    id: pendingSave.source === "mine" ? pendingSave.id : uid(),
    source: "mine",
    saved: true,
    name: $("sName").value.trim() || "Mijn route",
    desc: $("sDesc").value.trim(),
    marked: $("sMarked").value,
    coords: pendingSave.coords,
    profile: pendingSave.profile,
    distance: pendingSave.distance ?? G.length(pendingSave.coords),
    up: pendingSave.up, down: pendingSave.down,
    loop: pendingSave.loop ?? G.isLoop(pendingSave.coords),
    created: Date.now(),
    origin: pendingSave.osmId ? `osm:${pendingSave.osmId}` : pendingSave.source
  };
  await store.put("routes", r);
  closeModal("saveDlg");
  toast("Route bewaard in Mijn routes.");
  if (current && current.id === pendingSave.id) { current.saved = true; $("dSave").classList.add("hidden"); }
  pendingSave = null;
  renderMine();
});

// ------------------------------------------------------------------ plannen
const plan = { pts: [], segs: [], mode: "paths", loop: false };

// Eén plek die beslist wat een tik op de kaart doet.
let planMode = "auto";
let pickTarget = null; // "start" | "end" tijdens "kies op kaart"
map.on("click", (e) => {
  const p = [e.latlng.lat, e.latlng.lng];
  if (pickTarget) { setGenPoint(pickTarget, p, "Punt op de kaart"); return; }
  if (tracker.active || pickRouteStart) return;
  if (activeTab === "plan" && planMode === "draw") { addPlanPoint(p); return; }
  routesAtTap(e);
});

// Aangetikte gekleurde route(s) op de kaart openen.
let tapBusy = false;
async function routesAtTap(e) {
  if (map.getZoom() < 12 || tapBusy) return;
  tapBusy = true;
  const z = map.getZoom();
  const mPerPx = (40075016 * Math.cos((e.latlng.lat * Math.PI) / 180)) / 2 ** (z + 8);
  const busyTimer = setTimeout(() => $("busy").classList.remove("hidden"), 350);
  try {
    const found = await S.routesAt(e.latlng.lat, e.latlng.lng, Math.min(150, Math.max(15, mPerPx * 20)));
    if (!found.length) return;
    if (found.length === 1) { openDetail(found[0]); return; }
    const box = document.createElement("div"); box.className = "start-list";
    for (const r of found) {
      const btn = document.createElement("button");
      btn.innerHTML = `${trailSign(r)}<span>${esc(r.name)}</span><b>${G.km(r.distance)} km</b>`;
      btn.onclick = () => { map.closePopup(); openDetail(r); };
      box.append(btn);
    }
    L.popup({ autoPan: false, maxHeight: 260, className: "" }).setLatLng(e.latlng).setContent(box).openOn(map);
  } catch { toast("Route zoeken lukt niet. Probeer zo opnieuw."); }
  finally { clearTimeout(busyTimer); $("busy").classList.add("hidden"); tapBusy = false; }
}

// Punten staan in volgorde in plan.pts; bij een lus loopt het laatste stuk terug naar het eerste.
const SWAP_ICON = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10a8 8 0 0 1 14-3M19 2.500v5h-5M19.500 14a8 8 0 0 1-14 3M5 21.500v-5h5"/></svg>';
let planQueue = Promise.resolve(), swapFrom = null;
const planHistory = [], segCache = new Map();
const segKey = (a, b) => [plan.mode, gen.surface, gen.style, a[0], a[1], b[0], b[1]].join();

async function segment(a, b) {
  if (plan.mode === "line") return [a, b];
  const key = segKey(a, b);
  if (segCache.has(key)) return segCache.get(key);
  // Een paar alternatieven vergelijken volgens dezelfde instellingen als bij Automatisch.
  const found = (await Promise.all([0, 1, 2].map((alt) => S.routeDetailed([a, b], { alt }).catch(() => null)))).filter((r) => r && !r.forbidden);
  if (!found.length) { toast("Geen toegelaten wandelweg gevonden: stippel een ander punt aan."); throw new Error("geen route"); }
  const shortest = Math.min(...found.map((r) => G.length(r.coords)));
  const cost = (r) => {
    const st = analyse(r), extra = G.length(r.coords) / shortest - 1;
    if (gen.style !== "scenic") return extra;
    const surf = gen.surface === "unpaved" ? st.paved || 0 : gen.surface === "paved" ? st.unpaved || 0 : gen.surface === "mixed" ? Math.abs((st.paved || 0) - 0.5) : 0;
    return extra + surf + 4 * (st.busy || 0);
  };
  const best = found.sort((x, y) => cost(x) - cost(y))[0].coords;
  segCache.set(key, best);
  return best;
}

async function rebuild() {
  const n = plan.pts.length, count = n < 2 ? 0 : plan.loop && n > 2 ? n : n - 1;
  plan.segs = await Promise.all(Array.from({ length: count }, (_, i) => segment(plan.pts[i], plan.pts[(i + 1) % n])));
}
const snapshot = () => ({ pts: plan.pts.slice(), segs: plan.segs.slice(), loop: plan.loop });
function editPlan(fn) {
  planQueue = planQueue.then(async () => {
    const before = snapshot();
    try {
      fn(); await rebuild();
      if (plan.mode === "paths") trimJunctions();
      planHistory.push(before);
    } catch { Object.assign(plan, before); toast("Aanpassen mislukte."); }
    map.closePopup(); renderPlan();
  });
  return planQueue;
}

// Nieuw punt op de plaats waar het de minste omweg geeft.
function insertIndex(p) {
  const P = plan.pts, n = P.length, d = G.haversine;
  if (n < 2) return n;
  let best = n, cost = plan.loop ? Infinity : d(P[n - 1], p);
  for (let i = 0; i < (plan.loop ? n : n - 1); i++) {
    const c = d(P[i], p) + d(p, P[(i + 1) % n]) - d(P[i], P[(i + 1) % n]);
    if (c < cost) { cost = c; best = i + 1; }
  }
  return best;
}
const addPlanPoint = (p) => editPlan(() => plan.pts.splice(insertIndex(p), 0, p));
const insertPoint = (k, p) => editPlan(() => plan.pts.splice(k + 1, 0, p));
const removePoint = (i) => editPlan(() => plan.pts.splice(i, 1));
const movePoint = (i, p) => editPlan(() => { plan.pts[i] = p; });
const swapPoints = (i, j) => editPlan(() => { [plan.pts[i], plan.pts[j]] = [plan.pts[j], plan.pts[i]]; });

// Ligt een punt in een zijstraat, dan heen-en-terug wegknippen en het punt naar het kruispunt schuiven.
function trimJunctions() {
  for (let i = 1; i < plan.pts.length - 1; i++) {
    const a = plan.segs[i - 1], b = plan.segs[i];
    if (plan.pts[i].keep) continue; // bezienswaardigheid: daar wil je echt naartoe
    let k = 0;
    while (k < Math.min(a.length, b.length) - 1 && G.haversine(a[a.length - 1 - k], b[k]) < 6) k++;
    if (k < 2 || G.length(b.slice(0, k)) > 1000) continue;
    plan.segs[i - 1] = a.slice(0, a.length - k + 1);
    plan.segs[i] = b.slice(k - 1);
    plan.pts[i] = plan.segs[i][0].slice(0, 2);
    segCache.set(segKey(plan.pts[i - 1], plan.pts[i]), plan.segs[i - 1]);
    segCache.set(segKey(plan.pts[i], plan.pts[i + 1]), plan.segs[i]);
  }
}

// Een automatische route omzetten naar bewerkbare punten, zonder de lijn te veranderen.
function adoptRoute(coords) {
  const cum = G.cumulative(coords), total = cum[cum.length - 1];
  const n = Math.max(3, Math.min(10, Math.round(total / 1000)));
  const idx = [0];
  for (let k = 1; k < n; k++) {
    const i = cum.findIndex((d) => d >= (total * k) / n);
    if (i > idx[idx.length - 1] && i < coords.length - 1) idx.push(i);
  }
  idx.push(coords.length - 1);
  plan.loop = G.haversine(coords[0], coords[coords.length - 1]) < 60;
  plan.mode = "paths";
  plan.pts = (plan.loop ? idx.slice(0, -1) : idx).map((i) => coords[i].slice(0, 2));
  plan.segs = idx.slice(1).map((end, k) => coords.slice(idx[k], end + 1));
  plan.segs.forEach((s, i) => segCache.set(segKey(plan.pts[i], plan.pts[(i + 1) % plan.pts.length]), s));
  planHistory.length = 0;
  renderPlan();
}

function clearGenerated() {
  Object.values(gen.pins).forEach((p) => p && gen.layer.removeLayer(p));
  gen.pins = {}; gen.layer.clearLayers(); gen.list = [];
  $("genList").innerHTML = ""; $("genStatus").textContent = "";
}

// Bezienswaardigheden binnen 300 m van de route.
const poiLayer = L.layerGroup().addTo(map);
async function showSights() {
  const coords = planCoords();
  if (coords.length < 2) { toast("Teken eerst een route."); return; }
  toast("Bezienswaardigheden zoeken…");
  try {
    const near = G.sample(coords, 150).map((i) => coords[i]);
    const found = (await S.findSights(L.latLngBounds(coords).pad(0.1))).filter((s) => near.some((c) => G.haversine(c, [s.lat, s.lon]) < 300));
    poiLayer.clearLayers();
    for (const s of found) {
      const box = document.createElement("div"), btn = document.createElement("button");
      box.innerHTML = `<p><b>${esc(s.name)}</b></p>`;
      btn.className = "primary"; btn.textContent = "Voeg toe aan route";
      btn.onclick = () => { const p = [s.lat, s.lon]; p.keep = true; addPlanPoint(p); };
      box.append(btn);
      L.marker([s.lat, s.lon], { icon: L.divIcon({ className: "poi", html: "★", iconSize: [34, 34] }) }).bindPopup(box).addTo(poiLayer);
    }
    toast(found.length ? `${found.length} gevonden. Tik op een ster.` : "Niets gevonden langs deze route.");
  } catch { toast("Zoeken mislukte. Probeer later opnieuw."); }
}

function planCoords() {
  const out = [];
  plan.segs.forEach((s, i) => out.push(...(i ? s.slice(1) : s)));
  return out.length ? out : plan.pts.slice();
}

function renderPlan() {
  planLayer.clearLayers();
  const coords = planCoords();
  if (coords.length > 1) {
    L.polyline(coords, { className: "route-casing", interactive: false }).addTo(planLayer);
    L.polyline(coords, { className: "route-line plan", interactive: false }).addTo(planLayer);
  }
  // Brede onzichtbare lijn: tik erop om daar een punt tussen te zetten.
  plan.segs.forEach((seg, k) => {
    L.polyline(seg, { weight: 28, opacity: 0, bubblingMouseEvents: false })
      .on("click", (e) => insertPoint(k, [e.latlng.lat, e.latlng.lng])).addTo(planLayer);
  });
  plan.pts.forEach((p, i) => {
    const m = L.marker(p, { draggable: true, icon: L.divIcon({ className: "wp", html: `<span>${i + 1}</span>`, iconSize: [40, 40] }) }).addTo(planLayer);
    m.on("dragend", () => { const q = m.getLatLng(); movePoint(i, [q.lat, q.lng]); });
    m.on("click", () => {
      if (swapFrom != null) { const from = swapFrom; swapFrom = null; if (from !== i) swapPoints(from, i); return; }
      const box = document.createElement("div"); box.className = "pt-actions";
      const add = (cls, label, text, fn) => {
        const b = document.createElement("button");
        b.className = cls; b.textContent = text; if (cls === "swap") b.innerHTML = SWAP_ICON; b.setAttribute("aria-label", label); b.onclick = fn; box.append(b);
      };
      add("del", `Wis punt ${i + 1}`, "✕", () => removePoint(i));
      add("swap", `Wissel punt ${i + 1}`, "", () => { swapFrom = i; map.closePopup(); toast(`Tik op het punt waarmee je punt ${i + 1} wilt wisselen.`); });
      L.popup({ offset: [0, -12], closeButton: false, className: "pt-pop" }).setLatLng(m.getLatLng()).setContent(box).openOn(map);
    });
  });
  const d = G.length(coords);
  const up = G.climb(coords).up;
  $("planLoop").classList.toggle("on", plan.loop);
  $("planDist").textContent = G.km(d);
  $("planUp").textContent = coords.some((c) => c[2] != null) ? up : "–";
  $("planTime").textContent = G.duration(G.estimate(d, up, CFG));
}

document.querySelectorAll("[data-mode]").forEach((b) => {
  b.onclick = () => {
    plan.mode = b.dataset.mode;
    document.querySelectorAll("[data-mode]").forEach((x) => x.classList.toggle("on", x === b));
  };
});
$("planUndo").onclick = () => {
  planQueue = planQueue.then(() => {
    const prev = planHistory.pop();
    if (!prev) return;
    Object.assign(plan, prev); map.closePopup(); renderPlan();
  });
};
$("planClear").onclick = () => { poiLayer.clearLayers(); swapFrom = null; editPlan(() => { plan.pts = []; plan.loop = false; }); };
$("planSights").onclick = showSights;
$("planLoop").onclick = () => {
  if (plan.pts.length < 3) { toast("Zet eerst minstens drie punten."); return; }
  editPlan(() => { plan.loop = !plan.loop; });
};
$("planSave").onclick = () => {
  const coords = planCoords();
  if (coords.length < 2) { toast("Teken eerst een route."); return; }
  const s = S.summarize(coords);
  openDetail({ id: uid(), source: "plan", name: "Getekende route", coords, distance: s.distance, up: coords.some((c) => c[2] != null) ? s.up : undefined, down: s.down, loop: plan.loop || s.loop });
};

// ------------------------------------------------------------------ routegenerator
const gen = { kind: "loop", start: null, end: null, surface: "any", style: "scenic", list: [], sel: 0, seed: 1, layer: L.layerGroup().addTo(map), pins: {} };

function setPlanMode(mode) {
  planMode = mode; pickTarget = null;
  document.querySelectorAll("[data-planmode]").forEach((x) => x.classList.toggle("on", x.dataset.planmode === mode));
  $("genForm").classList.toggle("hidden", mode !== "auto");
  $("drawPane").classList.toggle("hidden", mode !== "draw");
  document.body.classList.toggle("drawing", mode === "draw");
  if (mode === "draw") clearGenerated();
  if (mode === "draw") { setSheet("min"); toast("Tik op de kaart voor een punt. Tik op een punt om het te wissen, of versleep het."); }
  else setSheet("max");
}
document.querySelectorAll("[data-planmode]").forEach((b) => b.onclick = () => {
  if (b.dataset.planmode === "draw" && gen.list.length) openModal("switchDlg");
  else setPlanMode(b.dataset.planmode);
});
$("switchKeep").onclick = () => {
  const coords = gen.list[gen.sel].coords;
  closeModal("switchDlg"); clearGenerated(); setPlanMode("draw"); adoptRoute(coords);
};
$("switchDrop").onclick = () => { closeModal("switchDlg"); clearGenerated(); setPlanMode("draw"); };
document.querySelectorAll("#genKind button").forEach((b) => b.onclick = () => {
  gen.kind = b.dataset.kind;
  document.querySelectorAll("#genKind button").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll(".ab-only").forEach((el) => el.classList.toggle("hidden", gen.kind !== "ab"));
  updateKm();
});
const chipGroup = (id, key) => $(id).addEventListener("click", (e) => {
  const b = e.target.closest(".chip"); if (!b) return;
  gen[key] = b.dataset.v;
  $(id).querySelectorAll(".chip").forEach((x) => x.classList.toggle("on", x === b));
  if (gen.list.length) rescore();
});
chipGroup("genSurface", "surface");
chipGroup("genStyle", "style");
function updateKm() {
  const ab = gen.kind === "ab", detour = $("genDetour").checked;
  $("genKm").disabled = ab && !detour;
  $("genKmOut").textContent = ab && !detour ? "zo kort mogelijk" : `${$("genKm").value} km`;
  $("kmLabel").textContent = ab ? "Totale afstand" : "Lengte van de lus";
}
$("genKm").addEventListener("input", updateKm);
$("genDetour").addEventListener("change", updateKm);
updateKm();

document.querySelectorAll(".pick").forEach((b) => b.onclick = () => {
  pickTarget = pickTarget === b.dataset.pick ? null : b.dataset.pick;
  document.querySelectorAll(".pick").forEach((x) => x.classList.toggle("on", x.dataset.pick === pickTarget));
  if (pickTarget) { setSheet("min"); toast(pickTarget === "start" ? "Tik op de kaart waar je wil starten." : "Tik op de kaart waar je naartoe wil."); }
});
$("genStart").addEventListener("input", () => { gen.start = null; dropPin("start"); });
$("genEnd").addEventListener("input", () => { gen.end = null; dropPin("end"); });

function dropPin(which) { if (gen.pins[which]) { gen.layer.removeLayer(gen.pins[which]); gen.pins[which] = null; } }
function setGenPoint(which, p, label) {
  gen[which] = p;
  $(which === "start" ? "genStart" : "genEnd").value = label;
  dropPin(which);
  gen.pins[which] = L.marker(p, { icon: L.divIcon({ className: "pin" + (which === "end" ? " end" : ""), html: `<span><b>${which === "start" ? "A" : "B"}</b></span>`, iconSize: [28, 28], iconAnchor: [14, 28] }) }).addTo(gen.layer);
  pickTarget = null;
  document.querySelectorAll(".pick").forEach((x) => x.classList.remove("on"));
  setSheet("max");
}

async function resolvePoint(which) {
  if (gen[which]) return gen[which];
  const txt = $(which === "start" ? "genStart" : "genEnd").value.trim();
  if (txt && !/^mijn locatie$/i.test(txt)) {
    const res = await S.geocode(txt);
    if (!res.length) throw new Error(`“${txt}” niet gevonden.`);
    setGenPoint(which, [res[0].lat, res[0].lon], res[0].name.split(",").slice(0, 2).join(","));
    return gen[which];
  }
  if (which === "end") throw new Error("Kies een bestemming (typ een plaats of tik op Kaart).");
  startWatch();
  if (me.pos) return me.pos.slice(0, 2);
  const p = await new Promise((ok, ko) => navigator.geolocation
    ? navigator.geolocation.getCurrentPosition((x) => { updateMe(x); ok(me.pos.slice(0, 2)); }, () => ko(new Error("Geen locatie. Typ een startplaats of kies op de kaart.")), { enableHighAccuracy: true, timeout: 15000 })
    : ko(new Error("Geen GPS beschikbaar.")));
  return p;
}

$("genForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  gen.seed = Math.floor(Math.random() * 1e9);
  await runGenerator();
});

function clearForSearch() {
  routeLayer.clearLayers(); listLayer.clearLayers(); startLine.clearLayers();
  gen.layer.eachLayer((l) => { if (!Object.values(gen.pins).includes(l)) gen.layer.removeLayer(l); });
  current = null; hidePeek();
}
async function runGenerator(more = false) {
  if (!more) clearForSearch();
  $("genMore").classList.add("hidden");
  const btn = $("genGo"), status = $("genStatus");
  btn.disabled = true;
  $("genList").innerHTML = "";
  gen.layer.eachLayer((l) => { if (!Object.values(gen.pins).includes(l)) gen.layer.removeLayer(l); });
  try {
    status.textContent = "Startpunt bepalen…";
    const start = await resolvePoint("start");
    const end = gen.kind === "ab" ? await resolvePoint("end") : null;
    const loop = gen.kind === "loop";
    const km = loop || $("genDetour").checked ? +$("genKm").value : null;
    if (end && G.haversine(start, end) > 60000) throw new Error("Bestemming ligt te ver (meer dan 60 km).");
    status.textContent = "Routes langs paden zoeken… (dit duurt even)";
    if (more) gen.seed = (gen.seed || 1) + 7;
    let list = await generate({ start, end, loop, km, surface: gen.surface, style: gen.style, variants: 4, seed: gen.seed, maxSeconds: 25 },
      (n, total) => { status.textContent = `Routes langs paden zoeken… ${n} van ${total}`; });
    const timedOut = list.timedOut;
    if (more && gen.list.length) { // nieuwe varianten toevoegen aan wat er al is
      const have = gen.list.map((v) => cellSet(v.coords));
      list = [...gen.list, ...list.filter((v) => !have.some((c) => similarity(c, cellSet(v.coords)) > 0.8))];
    }
    if (planMode !== "auto") { status.textContent = ""; return; } // intussen gaan tekenen
    if (!list.length) throw new Error("Geen route gevonden. Probeer een andere start of afstand.");
    gen.list = list;
    gen.opts = { start, end, loop, km };
    gen.sel = 0;
    status.textContent = timedOut ? `${list.length} route${list.length > 1 ? "s" : ""} gevonden binnen de tijdslimiet.` : `${list.length} route${list.length > 1 ? "s" : ""} gevonden.`;
    $("genMore").classList.remove("hidden");
    setSheet("mid");
    renderGen(true);
    setTimeout(() => status.scrollIntoView({ block: "start", behavior: "smooth" }), 300);
  } catch (err) {
    status.textContent = err.message || "Route maken mislukte. Heb je internet?";
  } finally {
    btn.disabled = false;
  }
}

function rescore() {
  // Opnieuw sorteren bij een andere voorkeur, zonder opnieuw te rekenen.
  const o = gen.opts;
  const opts = { ...o, surface: gen.surface, style: gen.style, targetMeters: o.km ? o.km * 1000 : null,
    directMeters: o.end ? G.haversine(o.start, o.end) * 1.3 : null };
  gen.list.forEach((v) => (v.score = scoreRoute(v.stats, opts)));
  gen.list.sort((x, y) => y.score - x.score);
  gen.sel = 0;
  renderGen(true);
}

const pct = (x) => (x == null ? "?" : Math.round(x * 100) + "%");
function genName(v) {
  const o = gen.opts;
  if (o.loop) return `Lus van ${G.km(v.stats.length)} km`;
  const dest = $("genEnd").value.trim() || "bestemming";
  return `Naar ${dest}`;
}
function renderGen(fit) {
  gen.layer.eachLayer((l) => { if (!Object.values(gen.pins).includes(l)) gen.layer.removeLayer(l); });
  gen.list.forEach((v, i) => {
    if (i === gen.sel) return;
    L.polyline(v.coords, { className: "route-line alt", interactive: true, bubblingMouseEvents: false }).on("click", () => { gen.sel = i; renderGen(false); }).addTo(gen.layer);
  });
  const cur = gen.list[gen.sel];
  L.polyline(cur.coords, { className: "route-casing", interactive: false }).addTo(gen.layer);
  L.polyline(cur.coords, { className: "route-line", interactive: false }).addTo(gen.layer);
  if (fit) { sheet.dataset.size = "min"; map.fitBounds(G.bounds(cur.coords), { padding: [30, 30], paddingBottomRight: [30, 170] }); }
  if (fit || peekGen && document.body.classList.contains("peeking")) showPeek(true);
  $("genList").innerHTML = gen.list.map((v, i) => {
    const a = v.stats;
    const surf = a.paved == null ? "" : `<div class="bar"><i class="u" style="width:${pct(a.unpaved)}"></i><i class="p" style="width:${pct(a.paved)}"></i></div>
      <span class="legend">${pct(a.unpaved)} onverhard · ${pct(a.paved)} verhard${a.nature != null ? ` · ${pct(a.nature)} paden` : ""}${a.busy > 0.05 ? ` · ${pct(a.busy)} drukkere weg` : ""}</span>`;
    return `<li><button type="button" class="gen-card${i === gen.sel ? " on" : ""}" data-i="${i}">
      <b>${i === 0 ? "Beste keuze · " : `Variant ${i + 1} · `}${G.km(a.length)} km</b>
      <span class="legend">${a.up ? `↑ ${a.up} m · ` : ""}± ${G.duration(G.estimate(a.length, a.up || 0, CFG))} wandelen${a.overlap > 0.1 ? ` · ${pct(a.overlap)} heen en terug` : ""}</span>
      ${surf}</button></li>`;
  }).join("") + `<li class="gen-actions"><button type="button" class="ghost" id="genMore">Andere varianten</button><button type="button" class="primary" id="genOpen">Bekijk &amp; start</button></li>`;
  $("genMore").onclick = () => { gen.seed++; runGenerator(); };
  $("genOpen").onclick = openGenerated;
}
$("genList").addEventListener("click", (e) => {
  const c = e.target.closest(".gen-card");
  if (c) { gen.sel = +c.dataset.i; renderGen(false); }
});

function openGenerated() {
  const v = gen.list[gen.sel];
  const a = v.stats;
  const r = {
    id: uid(), source: "gen", name: genName(v),
    desc: a.paved == null ? "Automatisch gemaakt langs wandelpaden." : `Automatisch gemaakt: ${pct(a.unpaved)} onverhard, ${pct(a.paved)} verhard.`,
    coords: v.coords, distance: a.length, up: v.coords.some((c) => c[2] != null) ? a.up : undefined, loop: gen.opts.loop
  };
  return openDetail(r);
}

// ------------------------------------------------------------------ knooppunten
// Startpunten van bewegwijzerde routes
let nodesOn = false, nodesKey = "";
const startLine = L.layerGroup();
$("btnNodes").onclick = () => {
  nodesOn = !nodesOn;
  toast(nodesOn ? "Startpunten van bewegwijzerde routes" : "Startpunten uit");
  $("btnNodes").classList.toggle("on", nodesOn);
  if (nodesOn) clearRoutes();
  if (nodesOn) { nodeLayer.addTo(map); startLine.addTo(map); nodesKey = ""; loadNodes(); }
  else { map.removeLayer(nodeLayer); map.removeLayer(startLine); }
};
map.on("moveend", () => { if (nodesOn) loadNodes(); });

async function loadNodes() {
  if (map.getZoom() < 13) { toast("Zoom verder in om startpunten te zien"); return; }
  const b = map.getBounds(), key = b.toBBoxString();
  if (key === nodesKey) return;
  nodesKey = key;
  $("btnNodes").classList.add("loading");
  try {
    const starts = await S.findStarts(b);
    if (key !== nodesKey) return;
    nodeLayer.clearLayers();
    for (const st of starts) {
      const box = document.createElement("div"); box.className = "start-list";
      for (const r of st.routes.sort((x, y) => x.km - y.km)) {
        const btn = document.createElement("button");
        btn.innerHTML = `${trailSign(r)}<span>${esc(r.name)}</span><b>${r.km.toFixed(1).replace(".", ",")} km</b>`;
        btn.onclick = () => { startLine.clearLayers(); L.polyline(r.lines, { color: r.color, weight: 5, interactive: false }).addTo(startLine); };
        box.append(btn);
      }
      L.marker(st.pos, { icon: L.divIcon({ className: "start-pin", html: String(st.routes.length), iconSize: [36, 36] }) })
        .bindPopup(box, { autoPan: false, maxHeight: 260 }).addTo(nodeLayer);
    }
    if (!starts.length) toast("Geen startpunten hier");
  } catch (e) { nodesKey = ""; toast("Startpunten laden lukt niet. De kaartserver is druk, probeer zo opnieuw."); }
  finally { $("btnNodes").classList.remove("loading"); }
}

// ------------------------------------------------------------------ mijn routes
async function renderMine() {
  const [routes, hikes] = await Promise.all([store.all("routes"), store.all("hikes")]);
  routes.sort((a, b) => b.created - a.created);
  hikes.sort((a, b) => b.created - a.created);
  $("myRoutes").innerHTML = routes.length ? routes.map(routeItem).join("") : '<li class="empty">Nog geen bewaarde routes. Bewaar er een uit Ontdek, plan er zelf een of importeer een GPX.</li>';
  $("myHikes").innerHTML = hikes.length
    ? hikes.map((h) => `<li><button class="item" data-hike="${esc(h.id)}"><i class="sw hike"></i><span><b>${esc(h.name)}</b><small>${new Date(h.created).toLocaleDateString("nl-BE", { day: "numeric", month: "short", year: "numeric" })} · ${G.km(h.distance)} km · ${G.duration(h.moving)}</small></span></button><button class="del-x" data-delhike="${esc(h.id)}" aria-label="Verwijderen"><svg class="ic" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg></button></li>`).join("")
    : '<li class="empty">Hier verschijnen je wandelingen zodra je er een volgt of opneemt.</li>';
  const now = new Date();
  const thisYear = hikes.filter((h) => new Date(h.created).getFullYear() === now.getFullYear());
  const sum = (a, k) => a.reduce((s, h) => s + (h[k] || 0), 0);
  $("myStats").innerHTML = `<div><b>${G.km(sum(thisYear, "distance"), 0)}</b><span>km in ${now.getFullYear()}</span></div><div><b>${thisYear.length}</b><span>wandelingen</span></div><div><b>${G.duration(sum(thisYear, "moving"))}</b><span>uur onderweg</span></div>`;
  mineCache = { routes, hikes };
}
let mineCache = { routes: [], hikes: [] };
$("myRoutes").addEventListener("click", (e) => {
  const b = e.target.closest(".item");
  if (b) openDetail(mineCache.routes.find((r) => r.id === b.dataset.id));
});
$("myHikes").addEventListener("click", (e) => {
  const b = e.target.closest(".item");
  if (b) openDetail(mineCache.hikes.find((r) => r.id === b.dataset.hike));
});

// GPX openen (bv. van wandelknooppunt.be, routen.be, ANWB…). Werkt vanuit Ontdek en Mijn routes.
async function importGpxFiles(files) {
  const added = [];
  for (const f of files) {
    try {
      const text = await f.text();
      const g = parseGPX(text, f.name.replace(/\.(gpx|xml)$/i, "").replace(/[_-]+/g, " "));
      if (g.coords.length < 2) throw new Error("te weinig punten");
      const s = S.summarize(g.coords);
      const r = {
        id: uid(), source: "mine", saved: true, name: g.name, desc: g.desc, coords: g.coords,
        distance: s.distance, up: g.coords.some((c) => c[2] != null) ? s.up : undefined, down: s.down, loop: s.loop, created: Date.now(), origin: "gpx"
      };
      await store.put("routes", r);
      added.push(r);
    } catch (err) { toast(`${f.name}: ${err.message}`, 5000); }
  }
  renderMine();
  if (added.length === 1) openDetail(added[0]); // meteen klaar om te starten
  else if (added.length > 1) toast(`${added.length} routes toegevoegd aan Mijn routes.`);
}
document.querySelectorAll(".gpx-pick").forEach((inp) => inp.addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  if (files.length) await importGpxFiles(files);
}));
// Op een computer: GPX-bestand op de kaart slepen.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  const files = Array.from(e.dataTransfer?.files || []).filter((f) => /\.(gpx|xml)$/i.test(f.name));
  if (files.length) importGpxFiles(files);
});

// ------------------------------------------------------------------ volgen & opnemen
const tracker = {
  active: false, paused: false, route: null, cum: null, total: 0,
  track: [], times: [], startTime: 0, moving: 0, lastFixTime: 0, hint: null,
  offCount: 0, offAlerted: false, follow: true, wake: null, timer: null, trackLine: null, startLine: null,
  maxAlong: 0,

  async start(route = null) {
    if (this.active) { toast("Er loopt al een wandeling."); return; }
    startWatch();
    this.active = true; this.paused = false;
    this.route = route && route.coords ? { ...route, coords: route.coords } : null;
    this.cum = this.route ? G.cumulative(this.route.coords) : null;
    this.total = this.cum ? this.cum[this.cum.length - 1] : 0;
    this.track = []; this.times = []; this.moving = 0; this.hint = null; this.maxAlong = 0;
    this.offCount = 0; this.offAlerted = false; this.backLine = null; this.backFrom = null;
    this.startTime = Date.now(); this.lastFixTime = 0;
    trackLayer.clearLayers();
    this.trackLine = L.polyline([], { className: "track-line", interactive: false }).addTo(trackLayer);
    if (this.route) drawRoute(this.route, false);
    $("navTitle").textContent = this.route ? this.route.name : "Vrije wandeling (opname)";
    $("navLeft").parentElement.classList.toggle("hidden", !this.route);
    $("navEta").parentElement.classList.toggle("hidden", !this.route);
    $("navProgress").parentElement.classList.toggle("hidden", !this.route);
    $("navBar").classList.remove("hidden");
    document.body.classList.add("navigating");
    setSheet("min");
    $("btnPause").textContent = "Pauze";
    this.timer = setInterval(() => this.tick(), 1000);
    this.keepAwake();
    unlockAudio();
    if (me.pos) { map.setView(me.pos, 17); this.onFix({ coords: { latitude: me.pos[0], longitude: me.pos[1], accuracy: me.acc || 30, altitude: me.pos[2] }, timestamp: Date.now() }); }
    toast(this.route ? "Route gestart. Veel wandelplezier!" : "Opname gestart.");
    this.persist();
  },

  async keepAwake() {
    const key = this.route ? "awakeRoute" : "awakeRec";
    const on = localStorage.getItem(key) ?? (this.route ? "1" : "0");
    $("btnAwake").classList.toggle("on", on === "1");
    try { this.wake && (await this.wake.release()); } catch {}
    this.wake = null;
    try { if (on === "1" && "wakeLock" in navigator) this.wake = await navigator.wakeLock.request("screen"); } catch { /* niet ondersteund */ }
  },

  onFix(p) {
    if (!this.active) return;
    const raw = [p.coords.latitude, p.coords.longitude, p.coords.altitude ?? undefined];
    const acc = p.coords.accuracy || 30;
    // Gemiddelde van de laatste fixes, nauwkeurige fixes tellen zwaarder mee.
    if (acc <= 100) { this.buf = [...(this.buf || []).slice(-2), { pos: raw, acc }]; }
    const w = (this.buf || []).map((f) => 1 / (f.acc * f.acc)), sw = w.reduce((x, y) => x + y, 0);
    const pos = sw ? [0, 1].map((k) => (this.buf || []).reduce((s, f, i) => s + f.pos[k] * w[i], 0) / sw).concat(raw[2]) : raw;
    this.acc = acc;
    this.updateBearing(pos);
    if (this.follow) map.panTo(pos, { animate: true });
    if (this.route && acc <= 100) this.guide(pos);
    if (this.paused || (p.coords.accuracy || 0) > 50) return;
    const last = this.track[this.track.length - 1];
    const now = p.timestamp || Date.now();
    if (last) {
      const d = G.haversine(last, pos);
      if (d < 4) return; // GPS-ruis
      const dt = (now - this.lastFixTime) / 1000;
      if (dt > 0 && d / dt > (CFG.maxSpeed || 8)) return; // onrealistisch snel (>29 km/u)
      if (dt > 0 && dt < 120) this.moving += dt;
    }
    const pt = [+pos[0].toFixed(6), +pos[1].toFixed(6)];
    if (pos[2] != null && Number.isFinite(pos[2])) pt.push(+pos[2].toFixed(1));
    this.track.push(pt);
    this.times.push(now);
    this.lastFixTime = now;
    this.trackLine.addLatLng(pos);
    if (this.track.length % 10 === 0) this.persist();
  },

  updateBearing(pos) {
    const prev = this.lastBearingPos;
    if (!prev) { this.lastBearingPos = pos; return; }
    if (G.haversine(prev, pos) < 8) return;
    const f1 = (prev[0] * Math.PI) / 180, f2 = (pos[0] * Math.PI) / 180, dl = ((pos[1] - prev[1]) * Math.PI) / 180;
    const target = (Math.atan2(Math.sin(dl) * Math.cos(f2), Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl)) * 180 / Math.PI + 360) % 360;
    this.lastBearingPos = pos;
    this.heading = this.heading == null ? target : this.heading + ((((target - this.heading) % 360) + 540) % 360 - 180) * 0.4;
    if (localStorage.getItem("orient") === "heading") map.setBearing((360 - this.heading) % 360);
  },
  guide(pos) {
    const r = this.route;
    let tol = Math.max(CFG.offRouteMeters, Math.min(120, 1.5 * (this.acc || 0)));
    let n = G.nearestOnLine(r.coords, this.cum, pos, this.hint);
    if (n.dist > tol) { // misschien staat de zoekhulp verkeerd: zoek over de hele route, maar niet ver terug
      const all = G.nearestOnLine(r.coords, this.cum, pos);
      if (all.dist < n.dist && all.along >= this.maxAlong - 100) n = all;
    }
    // Loop je in de richting van de route (of schuif je steeds verder langs de route op), dan mag je
    // tot 75 m ernaast zitten: andere kant van de straat, brede weg, GPS-afwijking. Tegen de richting in niet.
    const heading = this.heading ?? me.heading;
    if (heading != null && n.index < r.coords.length - 1) {
      let k = n.index + 1;
      while (k < r.coords.length - 1 && this.cum[k] - this.cum[n.index] < 25) k++;
      const a = r.coords[n.index], b = r.coords[k];
      const f1 = (a[0] * Math.PI) / 180, f2 = (b[0] * Math.PI) / 180, dl = ((b[1] - a[1]) * Math.PI) / 180;
      const routeBearing = (Math.atan2(Math.sin(dl) * Math.cos(f2), Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl)) * 180 / Math.PI + 360) % 360;
      const diff = Math.abs((((heading - routeBearing) % 360) + 540) % 360 - 180);
      if (diff <= 70) tol = Math.max(tol, 75);
    }
    this.fwd = n.along > (this.lastAlong ?? -1e9) + 3 ? (this.fwd || 0) + 1 : 0;
    this.lastAlong = n.along;
    if (this.fwd >= 3) tol = Math.max(tol, 75);
    const startDist = G.haversine(pos, r.coords[0]);
    // Nog niet aan de start? Toon een lijn naar het startpunt.
    if (this.maxAlong < 50 && startDist > 150 && n.dist > 60) {
      if (!this.startLine) this.startLine = L.polyline([pos, r.coords[0]], { className: "to-start", interactive: false }).addTo(trackLayer);
      else this.startLine.setLatLngs([pos, r.coords[0]]);
      this.alert(`Startpunt op ${startDist > 1000 ? G.km(startDist) + " km" : Math.round(startDist) + " m"}`, "info");
      return;
    }
    if (this.startLine) { trackLayer.removeLayer(this.startLine); this.startLine = null; }
    this.hint = n.index;
    // Terug op de route na een afwijking? Ga verder vanaf hier, niet vanaf het oude punt.
    if (this.offAlerted && n.dist <= tol) {
      const i = this.cum.findIndex((d, k) => d >= this.maxAlong - 30 && G.haversine(pos, r.coords[k]) <= tol);
      if (i >= 0) { this.maxAlong = this.cum[i]; this.hint = i; n.along = this.cum[i]; }
    }
    // Vooruitgang enkel aanvaarden als ze geloofwaardig is (voorkomt sprongen bij lussen of heen-en-terug).
    if (n.along > this.maxAlong && n.dist < tol && (this.maxAlong < 50 || n.along - this.maxAlong < 400)) this.maxAlong = n.along;
    else if (n.along - this.maxAlong >= 400) this.hint = G.nearestOnLine(r.coords, this.cum, pos, Math.max(0, this.hintFor(this.maxAlong))).index;

    if (n.dist > tol) {
      this.offCount++;
      if (this.offCount >= 5 && (this.acc || 0) <= 50) {
        this.alert(`Je bent ${Math.round(n.dist)} m van de route afgeweken`, "warn");
        if (!this.offAlerted) { this.offAlerted = true; signal("Let op, je loopt verkeerd. Volg de gele lijn."); }
        this.showWayBack(pos);
      }
    } else {
      if (this.offAlerted) signal("Je bent terug op de route.", true);
      this.offCount = 0; this.offAlerted = false; this.alert(null);
      this.hideWayBack();
    }
    const left = Math.max(0, this.total - this.maxAlong);
    $("navLeft").textContent = G.km(left);
    $("navProgress").style.width = `${Math.min(100, (this.maxAlong / this.total) * 100).toFixed(1)}%`;
    const speed = this.moving > 120 ? G.length(this.track) / this.moving : CFG.speedKmh / 3.6;
    const eta = new Date(Date.now() + (left / Math.max(0.6, speed)) * 1000);
    $("navEta").textContent = eta.toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" });
    if (left < 40 && this.maxAlong > this.total * 0.8 && !this.finishedSaid) {
      this.finishedSaid = true;
      signal("Je bent aangekomen. Proficiat!", true);
      this.alert("Aangekomen! Tik op Stop om je wandeling te bewaren.", "ok");
    }
  },

  // Gele lijn naar het dichtstbijzijnde punt van het stuk dat je nog moet wandelen.
  async showWayBack(pos) {
    const now = Date.now();
    if (this.backFrom && (now - this.backFrom.t < 15000 || G.haversine(pos, this.backFrom.pos) < 30)) return;
    const from = (this.backFrom = { t: now, pos });
    let best = null, cost = Infinity;
    this.route.coords.forEach((c, i) => {
      if (this.cum[i] < this.maxAlong - 30) return;
      // Kleine straf voor ver vooruit, zodat een lus niet meteen naar het einde springt.
      const v = G.haversine(pos, c) + 0.15 * (this.cum[i] - this.maxAlong);
      if (v < cost) { cost = v; best = c; }
    });
    if (!best) return;
    let path;
    try { path = await S.routeBetween([pos, best]); } catch { path = [pos, best]; }
    if (!this.active || !this.offAlerted || this.backFrom !== from) return;
    if (this.backLine) this.backLine.setLatLngs(path);
    else this.backLine = L.polyline(path, { color: "#f5a81f", weight: 6, dashArray: "0.1 12", lineCap: "round", interactive: false }).addTo(trackLayer);
  },
  hideWayBack() {
    if (this.backLine) trackLayer.removeLayer(this.backLine);
    this.backLine = null; this.backFrom = null;
  },
  hintFor(along) {
    let i = 0;
    while (i < this.cum.length - 2 && this.cum[i + 1] < along) i++;
    return i;
  },

  alert(msg, kind) {
    const a = $("navAlert");
    if (!msg) { a.classList.add("hidden"); return; }
    a.textContent = msg;
    a.className = "nav-alert " + (kind || "");
  },

  tick() {
    const el = (Date.now() - this.startTime) / 1000;
    $("navTime").textContent = G.duration(el);
    $("navDone").textContent = G.km(G.length(this.track));
  },

  togglePause() {
    this.paused = !this.paused;
    $("btnPause").textContent = this.paused ? "Verder" : "Pauze";
    this.lastFixTime = Date.now();
    toast(this.paused ? "Gepauzeerd." : "Verder wandelen.");
  },

  async stop() {
    if (!this.active) return;
    clearInterval(this.timer);
    this.active = false;
    try { this.wake && (await this.wake.release()); } catch {}
    this.wake = null;
    $("navBar").classList.add("hidden");
    document.body.classList.remove("navigating");
    this.finishedSaid = false;
    store.setKV("active", null).catch(() => {});
    if (this.track.length > 1) {
      const s = S.summarize(this.track);
      const hike = {
        id: uid(), source: "hike", saved: true,
        name: this.route ? this.route.name : `Wandeling ${new Date().toLocaleDateString("nl-BE", { day: "numeric", month: "long" })}`,
        desc: this.route ? "Gevolgd met Dwaalspoor" : "Opgenomen met Dwaalspoor",
        coords: this.track, times: this.times, distance: s.distance, up: this.track.some((c) => c[2] != null) ? s.up : undefined, down: s.down,
        loop: s.loop, moving: this.moving, created: this.startTime
      };
      await store.put("hikes", hike);
      toast(`Bewaard: ${G.km(hike.distance)} km in ${G.duration(this.moving)}.`, 5000);
      openDetail(hike);
    } else toast("Gestopt. Te weinig GPS-punten om te bewaren.");
    trackLayer.clearLayers();
  },

  persist() {
    if (!this.active) return;
    store.setKV("active", {
      route: this.route ? { name: this.route.name, coords: this.route.coords, source: this.route.source, id: this.route.id } : null,
      track: this.track, times: this.times, startTime: this.startTime, moving: this.moving
    }).catch(() => {});
  }
};

$("btnStop").onclick = () => {
  const b = $("btnStop");
  if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "Zeker?"; setTimeout(() => { delete b.dataset.armed; b.textContent = "Stop"; }, 3000); return; }
  delete b.dataset.armed; b.textContent = "Stop";
  tracker.stop();
};
$("btnPause").onclick = () => tracker.togglePause();
$("btnFollow").onclick = () => {
  tracker.follow = !tracker.follow;
  $("btnFollow").classList.toggle("on", tracker.follow);
  if (tracker.follow && me.pos) map.panTo(me.pos);
};
map.on("dragstart", () => { if (tracker.active && tracker.follow) { tracker.follow = false; $("btnFollow").classList.remove("on"); } });
$("btnRecord").onclick = () => tracker.start(null);

// Wakelock opnieuw aanvragen als de app terug zichtbaar wordt.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && tracker.active) tracker.keepAwake();
  if (document.visibilityState === "hidden" && tracker.active) tracker.persist();
});

// Kompas (iOS vraagt toestemming)
$("btnCompass").onclick = async () => {
  try {
    if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
      const res = await DeviceOrientationEvent.requestPermission();
      if (res !== "granted") { toast("Kompas niet toegestaan."); return; }
    }
    window.addEventListener("deviceorientation", (e) => {
      const h = e.webkitCompassHeading ?? (e.alpha != null ? 360 - e.alpha : null);
      if (h != null) setHeading(h);
    });
    $("btnCompass").classList.add("on");
    toast("Kompas aan: de pijl toont je kijkrichting.");
  } catch { toast("Kompas niet beschikbaar op dit toestel."); }
};

// ------------------------------------------------------------------ geluid & spraak
let audioCtx = null;
function unlockAudio() {
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch {}
}
function beep(good) {
  if (!audioCtx) return;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.frequency.value = good ? 880 : 440;
  g.gain.setValueAtTime(0.25, audioCtx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.5);
  o.connect(g).connect(audioCtx.destination);
  o.start(); o.stop(audioCtx.currentTime + 0.5);
}
function signal(text, good = false) {
  beep(good);
  if (navigator.vibrate) navigator.vibrate(good ? 100 : [200, 100, 200]);
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "nl-BE";
    speechSynthesis.speak(u);
  } catch {}
}

// ------------------------------------------------------------------ opstart
(async function boot() {
  await initLayers().catch(() => setBase("osm"));
  // Onderbroken wandeling herstellen (bv. na herladen van de app)
  const act = await store.getKV("active").catch(() => null);
  if (act && act.track && act.track.length) {
    await tracker.start(act.route);
    tracker.track = act.track; tracker.times = act.times || []; tracker.startTime = act.startTime; tracker.moving = act.moving || 0;
    tracker.trackLine.setLatLngs(act.track);
    tracker.lastFixTime = Date.now();
    toast("Je onderbroken wandeling loopt verder.", 4500);
    navigator.geolocation.getCurrentPosition((p) => { updateMe(p); map.setView(me.pos, 17, { animate: false }); }, () => {}, { enableHighAccuracy: true, timeout: 10000 });
  }
  // Start de GPS meteen als die al toegelaten is.
  try {
    const st = await navigator.permissions?.query({ name: "geolocation" });
    if (st && st.state === "granted") {
      startWatch();
      navigator.geolocation.getCurrentPosition((p) => { updateMe(p); map.setView(me.pos, tracker.active ? 17 : 14); }, () => {}, { enableHighAccuracy: true, timeout: 10000 });
    }
  } catch {}
  renderMine();
})();

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

// Voor testen in de console
window.wandelvrij = { map, tracker, store, openDetail };

// Knooppunten: enkel bij zelf tekenen.
const drawNodes = L.layerGroup().addTo(map);
let drawKey = "";
async function loadDrawNodes() {
  const on = document.body.classList.contains("drawing") && map.getZoom() >= 12;
  if (!on) { drawNodes.clearLayers(); drawKey = ""; return; }
  const key = map.getBounds().toBBoxString();
  if (key === drawKey) return;
  drawKey = key;
  try {
    const nodes = await S.findNodes(map.getBounds());
    if (key !== drawKey) return;
    drawNodes.clearLayers();
    for (const n of nodes) {
      L.marker([n.lat, n.lon], { icon: L.divIcon({ className: "knoop", html: esc(n.ref), iconSize: [30, 30] }) })
        .on("click", () => addPlanPoint([n.lat, n.lon])).addTo(drawNodes);
    }
  } catch { drawKey = ""; }
}
map.on("moveend", loadDrawNodes);
new MutationObserver(loadDrawNodes).observe(document.body, { attributes: true, attributeFilter: ["class"] });

// Kaart leegmaken bij wisselen tussen Plan en Zoek.
function clearRoutes() { routeLayer.clearLayers(); listLayer.clearLayers(); startLine.clearLayers(); clearGenerated(); current = null; hidePeek(); }
function startsOff() { if (nodesOn) $("btnNodes").click(); }
document.querySelectorAll('.tabs [data-tab="plan"], .tabs [data-tab="discover"]').forEach((b) => b.addEventListener("click", () => {
  clearRoutes();
  if (b.dataset.tab === "discover") { startsOff(); map.removeLayer(planLayer); $("routeList").innerHTML = ""; results = []; }
  else planLayer.addTo(map);
}));
["btnSearchPlace", "btnNear"].forEach((id) => $(id).addEventListener("click", startsOff));
$("searchPlace").addEventListener("keydown", (e) => { if (e.key === "Enter") startsOff(); });
document.querySelector('.tabs [data-tab="plan"]').click();
setSheet("min");

// Weer voor de plek die je op de kaart bekijkt (Open-Meteo).
const wxIcon = (code) => {
  const cloud = "M7 18h10a4 4 0 0 0 0-8a6 6 0 0 0-11.500 1.500A3.300 3.300 0 0 0 7 18z";
  const d = code <= 1 ? "M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"
    : code <= 3 ? cloud : code <= 48 ? "M4 9h16M3 13h18M5 17h14"
    : code >= 95 ? cloud + "M12 17l-2 3h3l-2 3" : (code >= 71 && code <= 77) || code === 85 || code === 86 ? cloud + "M8 21h.1M12 22h.1M16 21h.1"
    : cloud + "M9 20l-1 2M13 20l-1 2M17 20l-1 2";
  return `<svg class="ic" viewBox="0 0 24 24"><path d="${d}"/></svg>`;
};
let wxAt = null, wxTime = 0, wxTimer;
async function loadWeather() {
  const c = map.getCenter();
  if (map.getZoom() < 8 || (wxAt && c.distanceTo(wxAt) < 5000 && Date.now() - wxTime < 9e5)) return;
  wxAt = c; wxTime = Date.now();
  try {
    const w = await (await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${c.lat.toFixed(3)}&longitude=${c.lng.toFixed(3)}&current=temperature_2m,weather_code,wind_speed_10m&hourly=temperature_2m,precipitation_probability,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=4`)).json();
    if (wxAt !== c) return;
    const t = Math.round(w.current.temperature_2m);
    $("wx").innerHTML = `${wxIcon(w.current.weather_code)} ${t}°`;
    $("wx").classList.remove("hidden");
    const from = w.hourly.time.findIndex((x) => x >= w.current.time.slice(0, 13));
    const row = (label, code, temp, rain) => `<div class="wx-row"><span>${label}</span>${wxIcon(code)}<b>${temp}</b><small>${rain ?? "–"}% neerslag</small></div>`;
    const wc = w.current.weather_code, kind = wc >= 51 ? "rain" : wc >= 2 ? "cloud" : "sun";
    $("wxBody").innerHTML = `<div class="wx-hero ${kind}">${wxIcon(wc)}<div><h2>${t}°</h2><small>Wind ${Math.round(w.current.wind_speed_10m)} km/u</small></div></div>`
      + [0, 2, 4, 6, 8].map((k) => from + k).filter((i) => i >= 0 && w.hourly.time[i]).map((i) => row(w.hourly.time[i].slice(11, 16), w.hourly.weather_code[i], `${Math.round(w.hourly.temperature_2m[i])}°`, w.hourly.precipitation_probability[i])).join("")
      + "<hr>" + w.daily.time.map((day, i) => row(new Date(day).toLocaleDateString("nl-BE", { weekday: "short" }), w.daily.weather_code[i], `${Math.round(w.daily.temperature_2m_min[i])}° / ${Math.round(w.daily.temperature_2m_max[i])}°`, w.daily.precipitation_probability_max[i])).join("");
  } catch { wxAt = null; $("wx").classList.add("hidden"); }
}
map.on("moveend", () => { clearTimeout(wxTimer); wxTimer = setTimeout(loadWeather, 800); });
$("wx").onclick = () => openModal("wxDlg");
loadWeather();

// Het teken van de wegwijzer, in de juiste kleur.
function trailSign(r) {
  const t = `${r.symbol || ""} ${r.name}`.toLowerCase();
  const colors = [[/blue|blauw/, "#1e6fd9"], [/red|rode|rood/, "#d32f2f"], [/yellow|gele|geel/, "#f2c200"], [/green|groen/, "#2e8b3d"], [/orange|oranje/, "#f57c00"], [/purple|paars/, "#7b3fb5"], [/black|zwart/, "#222"], [/white|witte?\b/, "#fff"]];
  const fore = (r.symbol || "").split(":").slice(2).join(" ") + " " + r.name.toLowerCase();
  const color = colors.find(([re]) => re.test(fore))?.[1] || colors.find(([re]) => re.test(t))?.[1] || r.color;
  const shape = /triangle|driehoek/.test(t) ? "M12 3l10 18H2z" : /diamond|ruit/.test(t) ? "M12 2l10 10-10 10L2 12z"
    : /rectangle|bar|rechthoek|balk/.test(t) ? "M3 8h18v8H3z" : /square|vierkant/.test(t) ? "M4 4h16v16H4z"
    : /cross|kruis/.test(t) ? "M9 3h6v6h6v6h-6v6H9v-6H3V9h6z" : /hexagon|zeshoek/.test(t) ? "M7 3h10l5 9-5 9H7l-5-9z"
    : "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z";
  return `<svg class="sign" viewBox="0 0 24 24"><path d="${shape}" fill="${esc(color)}"/></svg>`;
}

$("btnAwake").onclick = () => {
  const key = tracker.route ? "awakeRoute" : "awakeRec";
  const on = (localStorage.getItem(key) ?? (tracker.route ? "1" : "0")) === "1";
  localStorage.setItem(key, on ? "0" : "1");
  tracker.keepAwake();
  toast(on ? "Scherm mag uitgaan" : "Scherm blijft aan");
};

// Bewaarde route verwijderen: even vasthouden en naar links vegen.
(() => {
  const list = $("myRoutes"); let item = null, x0 = 0, y0 = 0, timer = null, armed = false;
  const reset = () => { clearTimeout(timer); if (item) { item.style.transform = ""; item.style.opacity = ""; } item = null; armed = false; };
  list.addEventListener("touchstart", (e) => {
    item = e.target.closest("li:has(.item)"); if (!item) return;
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
    timer = setTimeout(() => { armed = true; item.classList.add("armed"); navigator.vibrate?.(20); }, 450);
  }, { passive: true });
  list.addEventListener("touchmove", (e) => {
    if (!item) return;
    const dx = e.touches[0].clientX - x0;
    if (!armed) { if (Math.abs(dx) > 10 || Math.abs(e.touches[0].clientY - y0) > 10) reset(); return; }
    e.preventDefault(); item.style.transform = `translateX(${Math.min(0, dx)}px)`; item.style.opacity = String(1 + Math.min(0, dx) / 300);
  }, { passive: false });
  list.addEventListener("touchend", async (e) => {
    if (!item) return;
    const dx = e.changedTouches[0].clientX - x0, id = item.querySelector(".item")?.dataset.id, was = armed;
    item.classList.remove("armed"); reset();
    if (was && dx < -90 && id && confirm("Deze route verwijderen?")) { await store.del("routes", id); renderMine(); toast("Verwijderd"); }
  });
  list.addEventListener("click", (e) => { if (armed) e.stopPropagation(); }, true);
})();

$("myRoutes").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-del]"); if (!b) return;
  e.stopPropagation();
  if (!b.dataset.armed) { b.dataset.armed = "1"; b.classList.add("armed"); setTimeout(() => { delete b.dataset.armed; b.classList.remove("armed"); }, 3000); toast("Tik nogmaals om te verwijderen"); return; }
  await store.del("routes", b.dataset.del); renderMine(); toast("Verwijderd");
}, true);

// Kaart: noorden boven of draaien met je looprichting.
function applyOrient() {
  const heading = localStorage.getItem("orient") === "heading";
  $("btnOrient").classList.toggle("on", heading);
  if (!heading) map.setBearing(0);
  else if (tracker.heading != null) map.setBearing((360 - tracker.heading) % 360);
}
$("btnOrient").onclick = () => {
  const heading = localStorage.getItem("orient") === "heading";
  localStorage.setItem("orient", heading ? "north" : "heading");
  applyOrient(); toast(heading ? "Noorden boven" : "Kaart draait mee");
};
$("btnOrient").classList.toggle("on", localStorage.getItem("orient") === "heading");

$("myHikes").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-delhike]"); if (!b) return;
  e.stopPropagation();
  if (!b.dataset.armed) { b.dataset.armed = "1"; b.classList.add("armed"); setTimeout(() => { delete b.dataset.armed; b.classList.remove("armed"); }, 3000); toast("Tik nogmaals om te verwijderen"); return; }
  await store.del("hikes", b.dataset.delhike); renderMine(); toast("Verwijderd");
}, true);

// Terug/stop: routes van de kaart halen.
const parkLayer = L.layerGroup().addTo(map);
let pickRouteStart = false;
$("peekClose").onclick = () => { parkLayer.clearLayers(); pickRouteStart = false; clearRoutes(); setSheet("min"); };

// Parkeerplaatsen vlak bij de gekozen route.
$("peekPark").onclick = async () => {
  if (parkLayer.getLayers().length) { parkLayer.clearLayers(); $("peekPark").classList.remove("on"); return; }
  const c = peekGen ? gen.list[gen.sel].coords : current?.coords;
  if (!c) return;
  $("busy").classList.remove("hidden");
  try {
    const spots = await S.parkingNear(c);
    for (const p of spots) {
      const box = document.createElement("div"), btn = document.createElement("button");
      box.innerHTML = `<p><b>${esc(p.name)}</b></p>`;
      btn.className = "primary"; btn.textContent = "Start hier";
      btn.onclick = () => { map.closePopup(); setRouteStart([p.lat, p.lon]); };
      box.append(btn);
      L.marker([p.lat, p.lon], { icon: L.divIcon({ className: "park", html: "P", iconSize: [32, 32] }) }).bindPopup(box).addTo(parkLayer);
    }
    $("peekPark").classList.toggle("on", spots.length > 0);
    toast(spots.length ? `${spots.length} parkings` : "Geen parkings gevonden");
  } catch { toast("Parkings zoeken lukt niet."); }
  finally { $("busy").classList.add("hidden"); }
};

// Startpunt verplaatsen naar het dichtstbijzijnde punt op de route.
async function setRouteStart(pos) {
  if (peekGen) await openGenerated();
  if (!current) return;
  const coords = current.coords, cum = G.cumulative(coords);
  const n = G.nearestOnLine(coords, cum, pos);
  const i = n.index;
  if (i <= 0 || i >= coords.length - 1) { toast("Dit is al het startpunt"); return; }
  const loop = G.haversine(coords[0], coords[coords.length - 1]) < 60;
  const next = loop ? coords.slice(i).concat(coords.slice(1, i + 1)) : coords.slice(i);
  const sum = S.summarize(next);
  await openDetail({ ...current, id: uid(), coords: next, distance: sum.distance, up: sum.up, down: sum.down, loop });
  toast(loop ? "Start verplaatst" : "Route begint nu hier");
}
$("peekPick").onclick = () => { pickRouteStart = !pickRouteStart; $("peekPick").classList.toggle("on", pickRouteStart); if (pickRouteStart) toast("Tik op de kaart waar je start"); };
map.on("click", (e) => { if (pickRouteStart) { pickRouteStart = false; $("peekPick").classList.remove("on"); setRouteStart([e.latlng.lat, e.latlng.lng]); } });

// Feedback en bugmeldingen: GitHub-melding of mail, met versie en toestel erbij (geen locatie).
(() => {
  const version = $("infoDlg").querySelector(".muted").textContent.replace("Versie ", "");
  const info = `\n\n---\nVersie ${version}\nToestel: ${navigator.userAgent}\nSchermgrootte: ${innerWidth}x${innerHeight}`;
  const text = (kind) => ({ title: kind === "bug" ? "Bug: " : "Idee: ", body: (kind === "bug" ? "Wat ging er mis?\n\nWat deed je net voor het misging?\n\n" : "Mijn idee:\n\n") + info });
  const send = (kind) => {
    const t = text(kind), repo = CFG.githubRepo;
    if (!repo || repo.startsWith("JOUW")) { toast("Feedback is nog niet ingesteld."); return; }
    open(`https://github.com/${repo}/issues/new?title=${encodeURIComponent(t.title)}&body=${encodeURIComponent(t.body)}&labels=${kind === "bug" ? "bug" : "idee"}`, "_blank", "noopener");
  };
  $("fbBug").onclick = () => send("bug");
  $("fbIdea").onclick = () => send("idea");
  if (CFG.feedbackEmail) {
    $("fbMail").classList.remove("hidden");
    $("fbMail").onclick = () => { const t = text("bug"); location.href = `mailto:${CFG.feedbackEmail}?subject=${encodeURIComponent("Dwaalspoor " + version)}&body=${encodeURIComponent(t.body)}`; };
  }
})();

$("genMore").onclick = () => runGenerator(true);

// Schuifbalk als golvende stippellijn.
document.querySelectorAll('input[type="range"]').forEach((inp) => {
  const w = document.createElement("div"); w.className = "wave-range";
  w.innerHTML = `<svg class="wv" viewBox="0 0 360 34" preserveAspectRatio="none" aria-hidden="true"><circle cx="10.0" cy="24.1" r="3.3"/><circle cx="19.8" cy="23.5" r="2.9"/><circle cx="29.0" cy="24.3" r="2.5"/><circle cx="37.9" cy="22.5" r="2.6"/><circle cx="47.2" cy="18.9" r="2.5"/><circle cx="56.7" cy="17.8" r="2.9"/><circle cx="66.3" cy="19.0" r="2.5"/><circle cx="75.9" cy="22.9" r="3.0"/><circle cx="85.4" cy="25.9" r="2.7"/><circle cx="95.0" cy="24.1" r="2.9"/><circle cx="104.5" cy="20.2" r="2.5"/><circle cx="113.7" cy="16.8" r="2.9"/><circle cx="123.0" cy="13.9" r="2.6"/><circle cx="131.9" cy="11.9" r="3.1"/><circle cx="140.8" cy="9.6" r="2.5"/><circle cx="149.6" cy="7.0" r="2.9"/><circle cx="159.3" cy="4.2" r="2.7"/><circle cx="168.3" cy="3.9" r="3.1"/><circle cx="177.7" cy="7.1" r="2.5"/><circle cx="187.3" cy="13.2" r="3.1"/><circle cx="196.3" cy="16.9" r="3.2"/><circle cx="205.7" cy="18.6" r="2.6"/><circle cx="215.6" cy="16.0" r="2.8"/><circle cx="224.3" cy="16.3" r="3.0"/><circle cx="234.2" cy="17.0" r="3.3"/><circle cx="243.5" cy="18.8" r="3.1"/><circle cx="252.6" cy="19.5" r="2.7"/><circle cx="261.6" cy="17.5" r="2.8"/><circle cx="270.5" cy="18.5" r="3.3"/><circle cx="279.5" cy="18.8" r="2.9"/><circle cx="288.4" cy="23.5" r="3.1"/><circle cx="297.4" cy="27.9" r="3.2"/><circle cx="306.6" cy="30.2" r="3.2"/><circle cx="316.3" cy="29.7" r="3.0"/><circle cx="325.5" cy="25.4" r="3.1"/><circle cx="334.9" cy="20.7" r="2.7"/><circle cx="344.1" cy="19.2" r="2.9"/></svg><div class="wv-fill"><svg class="wv" viewBox="0 0 360 34" preserveAspectRatio="none" aria-hidden="true"><circle cx="10.0" cy="24.1" r="3.3"/><circle cx="19.8" cy="23.5" r="2.9"/><circle cx="29.0" cy="24.3" r="2.5"/><circle cx="37.9" cy="22.5" r="2.6"/><circle cx="47.2" cy="18.9" r="2.5"/><circle cx="56.7" cy="17.8" r="2.9"/><circle cx="66.3" cy="19.0" r="2.5"/><circle cx="75.9" cy="22.9" r="3.0"/><circle cx="85.4" cy="25.9" r="2.7"/><circle cx="95.0" cy="24.1" r="2.9"/><circle cx="104.5" cy="20.2" r="2.5"/><circle cx="113.7" cy="16.8" r="2.9"/><circle cx="123.0" cy="13.9" r="2.6"/><circle cx="131.9" cy="11.9" r="3.1"/><circle cx="140.8" cy="9.6" r="2.5"/><circle cx="149.6" cy="7.0" r="2.9"/><circle cx="159.3" cy="4.2" r="2.7"/><circle cx="168.3" cy="3.9" r="3.1"/><circle cx="177.7" cy="7.1" r="2.5"/><circle cx="187.3" cy="13.2" r="3.1"/><circle cx="196.3" cy="16.9" r="3.2"/><circle cx="205.7" cy="18.6" r="2.6"/><circle cx="215.6" cy="16.0" r="2.8"/><circle cx="224.3" cy="16.3" r="3.0"/><circle cx="234.2" cy="17.0" r="3.3"/><circle cx="243.5" cy="18.8" r="3.1"/><circle cx="252.6" cy="19.5" r="2.7"/><circle cx="261.6" cy="17.5" r="2.8"/><circle cx="270.5" cy="18.5" r="3.3"/><circle cx="279.5" cy="18.8" r="2.9"/><circle cx="288.4" cy="23.5" r="3.1"/><circle cx="297.4" cy="27.9" r="3.2"/><circle cx="306.6" cy="30.2" r="3.2"/><circle cx="316.3" cy="29.7" r="3.0"/><circle cx="325.5" cy="25.4" r="3.1"/><circle cx="334.9" cy="20.7" r="2.7"/><circle cx="344.1" cy="19.2" r="2.9"/></svg></div>`;
  inp.before(w); w.append(inp);
  const yAt = (x) => 17 + 7.5 * Math.sin(x / 41 + 0.6) + 4.5 * Math.sin(x / 17 + 1.9) + 2.2 * Math.sin(x / 8.7 + 4.1);
  const upd = () => {
    const f = (inp.value - inp.min) / (inp.max - inp.min), W = w.clientWidth || 340;
    w.style.setProperty("--f", f);
    inp.style.setProperty("--ty", `${(yAt(((14 + (W - 28) * f) / W) * 360) - 17).toFixed(1)}px`); // bolletje volgt de golf
  };
  inp.addEventListener("input", upd); addEventListener("resize", upd); new ResizeObserver(upd).observe(w); upd();
});
