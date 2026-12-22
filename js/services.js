// Gratis externe diensten: OpenStreetMap (Overpass), BRouter, Open-Meteo, Nominatim.
import { removeSpurs, haversine } from "./geo.js";
import { chainSegments, sample, length, climb, isLoop } from "./geo.js";
import { parseGPX } from "./gpx.js";

const CFG = window.WANDELVRIJ_CONFIG;

async function fetchJSON(url, opts = {}, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!r.ok) throw new Error(`Server gaf fout ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

async function overpass(query) {
  let lastErr;
  for (const ep of CFG.overpass) {
    try {
      return await fetchJSON(ep, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(query)
      }, 40000);
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("OpenStreetMap is niet bereikbaar.");
}

const NETWORK = { iwn: "Internationaal", nwn: "Nationaal", rwn: "Regionaal", lwn: "Lokaal" };

/** Wandelroutes (OSM-relaties) binnen een kaartgebied. */
export async function findOsmRoutes(b) {
  const bbox = `${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}`;
  const q = `[out:json][timeout:25];relation["type"="route"]["route"~"^(hiking|foot|walking)$"](${bbox});out tags bb 120;`;
  const data = await overpass(q);
  return (data.elements || [])
    .filter((e) => e.tags && (e.tags.name || e.tags.ref))
    // Knooppuntverbindingen (enkel twee nummers) zijn geen echte routes.
    .filter((e) => !/^\d{1,3}\s*[-–]\s*\d{1,3}$/.test(e.tags.name || e.tags.ref || ""))
    // Geen "routes" van minder dan 1 km.
    .filter((e) => {
      const km = parseFloat(String(e.tags.distance || "").replace(",", "."));
      if (km) return km >= 1;
      const x = e.bounds;
      return !x || haversine([x.minlat, x.minlon], [x.maxlat, x.maxlon]) >= 400;
    })
    .map((e) => {
      const t = e.tags;
      const distKm = parseFloat(String(t.distance || "").replace(",", "."));
      const center = e.bounds ? [(e.bounds.minlat + e.bounds.maxlat) / 2, (e.bounds.minlon + e.bounds.maxlon) / 2] : null;
      return {
        id: "osm-" + e.id,
        osmId: e.id,
        source: "osm",
        name: t.name || t.ref,
        desc: [t.description, t.from && t.to ? `Van ${t.from} naar ${t.to}` : "", t.operator ? `Beheer: ${t.operator}` : ""].filter(Boolean).join(" · "),
        network: NETWORK[t.network] || "",
        loop: t.roundtrip === "yes" || undefined,
        distance: Number.isFinite(distKm) ? distKm * 1000 : null,
        color: t.colour || null,
        center,
        bbox: e.bounds ? [[e.bounds.minlat, e.bounds.minlon], [e.bounds.maxlat, e.bounds.maxlon]] : null
      };
    });
}

const GROUP = { INT: "Internationaal", NAT: "Nationaal", REG: "Regionaal", LOC: "Lokaal" };

/**
 * Routes zoeken op naam (bv. "GR 5", "Kempen", "Muziekbos").
 * Eerst via Waymarked Trails (snel, wereldwijd), anders via Overpass binnen het opgegeven gebied.
 */
export async function searchRoutesByName(q, b) {
  try {
    const d = await fetchJSON(`${CFG.waymarked}/list/search?query=${encodeURIComponent(q)}&limit=40`, {}, 12000);
    const res = (d.results || []).filter((r) => r.type === "relation" && r.name);
    if (res.length) {
      return res.map((r) => ({
        id: "osm-" + r.id, osmId: r.id, source: "osm",
        name: r.name + (r.ref && !r.name.includes(r.ref) ? ` (${r.ref})` : ""),
        network: GROUP[r.group] || "",
        loop: r.linear === "no" || undefined,
        distance: null
      }));
    }
  } catch { /* val terug op Overpass */ }
  const safe = q.replace(/[\\^$.*+?()[\]{}|"]/g, "\\\\$&");
  const bbox = `${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}`;
  const data = await overpass(`[out:json][timeout:25];relation["type"="route"]["route"~"^(hiking|foot|walking)$"]["name"~"${safe}",i](${bbox});out tags bb 60;`);
  return (data.elements || []).filter((e) => e.tags && e.tags.name).map((e) => ({
    id: "osm-" + e.id, osmId: e.id, source: "osm", name: e.tags.name,
    network: NETWORK[e.tags.network] || "", loop: e.tags.roundtrip === "yes" || undefined,
    distance: parseFloat(String(e.tags.distance || "").replace(",", ".")) * 1000 || null,
    center: e.bounds ? [(e.bounds.minlat + e.bounds.maxlat) / 2, (e.bounds.minlon + e.bounds.maxlon) / 2] : null
  }));
}

/** Volledige geometrie van een OSM-route: eerst Overpass, anders het GPX-bestand van Waymarked Trails. */
export async function loadOsmGeometry(osmId) {
  try {
    const line = await loadOsmGeometryOverpass(osmId);
    if (line.length > 1) return line;
  } catch (e) { /* probeer het alternatief */ }
  const r = await fetch(`${CFG.waymarked}/details/relation/${osmId}/gpx`);
  if (!r.ok) throw new Error("Route kon niet geladen worden.");
  return parseGPX(await r.text()).coords;
}

async function loadOsmGeometryOverpass(osmId) {
  const q = `[out:json][timeout:40];relation(${osmId});out geom;rel(r);out geom;`;
  const data = await overpass(q);
  const rels = new Map((data.elements || []).filter((e) => e.type === "relation").map((e) => [e.id, e]));
  const main = rels.get(osmId);
  if (!main) throw new Error("Route niet gevonden.");
  const segs = [];
  const collect = (rel, depth = 0) => {
    for (const m of rel.members || []) {
      if (m.type === "way" && m.geometry && (!m.role || m.role === "forward" || m.role === "backward" || m.role === "main")) {
        segs.push(m.geometry.filter(Boolean).map((g) => [g.lat, g.lon]));
      } else if (m.type === "relation" && depth < 2 && rels.has(m.ref)) {
        collect(rels.get(m.ref), depth + 1);
      }
    }
  };
  collect(main);
  // Sommige relaties gebruiken andere rollen (bv. "alternative"): neem dan alles.
  if (!segs.length) for (const m of main.members || []) if (m.type === "way" && m.geometry) segs.push(m.geometry.filter(Boolean).map((g) => [g.lat, g.lon]));
  return chainSegments(segs);
}

/** Wandelknooppunten (rwn_ref / lwn_ref) in een gebied. */
// Officieel wandelnetwerk van Toerisme Vlaanderen (open data).
async function tvl(type, b) {
  const bbox = `${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()},EPSG:4326`;
  const url = `https://geodata.toerismevlaanderen.be/geoserver/wfs?service=WFS&version=1.1.0&request=GetFeature&typeNames=tvl:${type}&outputFormat=application/json&srsName=EPSG:4326&maxFeatures=1500&bbox=${bbox}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error("Toerisme Vlaanderen niet bereikbaar");
  return (await r.json()).features || [];
}
export const findSegments = (b) => tvl("traject_wandel", b);

export async function findNodes(b) {
  try {
    const found = (await tvl("knoop_wandel", b)).map((f) => {
      const p = f.properties || {};
      const key = Object.keys(p).find((k) => /^(knoop|knooppunt)_?(nr|nummer)$/i.test(k));
      const [lon, lat] = f.geometry.coordinates.flat(Infinity);
      return { id: f.id, lat, lon, ref: key ? p[key] : null };
    }).filter((n) => n.ref != null && Math.abs(n.lat) <= 90);
    if (found.length) return found;
  } catch { /* dan via OpenStreetMap */ }
  const bbox = `${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}`;
  const q = `[out:json][timeout:20];(node["rwn_ref"](${bbox});node["lwn_ref"](${bbox}););out body 600;`;
  const data = await overpass(q);
  return (data.elements || []).map((e) => ({ id: e.id, lat: e.lat, lon: e.lon, ref: e.tags.rwn_ref || e.tags.lwn_ref }));
}

/** Hoogtes toevoegen via Open-Meteo (max 100 punten per aanvraag). */
export async function addElevation(coords, maxPoints = 200) {
  const idx = sample(coords, maxPoints);
  const out = [];
  for (let i = 0; i < idx.length; i += 100) {
    const chunk = idx.slice(i, i + 100);
    const lat = chunk.map((k) => coords[k][0].toFixed(5)).join(",");
    const lon = chunk.map((k) => coords[k][1].toFixed(5)).join(",");
    const d = await fetchJSON(`${CFG.elevation}?latitude=${lat}&longitude=${lon}`);
    chunk.forEach((k, j) => out.push([coords[k][0], coords[k][1], d.elevation[j]]));
  }
  return out; // vereenvoudigd profiel met hoogtes
}

/**
 * Route langs paden berekenen met BRouter.
 * Geeft ook per stuk de OSM-kenmerken terug (wegtype, ondergrond) om varianten te kunnen beoordelen.
 */
export async function routeDetailed(points, { alt = 0, profile = CFG.brouterProfile } = {}) {
  const lonlats = points.map((p) => `${p[1].toFixed(6)},${p[0].toFixed(6)}`).join("|");
  const url = `${CFG.brouter}?lonlats=${lonlats}&profile=${profile}&alternativeidx=${alt}&format=geojson`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 30000);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error((await r.text()).slice(0, 140) || "Routeplanner gaf een fout.");
    const gj = await r.json();
    const f = gj.features[0];
    const coords = removeSpurs(f.geometry.coordinates.map((c) => (c.length > 2 ? [c[1], c[0], c[2]] : [c[1], c[0]])));
    const segments = [];
    const msg = f.properties && f.properties.messages;
    if (Array.isArray(msg) && msg.length > 1) {
      const head = msg[0];
      const iDist = head.indexOf("Distance"), iTags = head.indexOf("WayTags");
      for (const row of msg.slice(1)) segments.push({ dist: +row[iDist] || 0, tags: parseTags(row[iTags]) });
    }
    // Nooit snelwegen of wegen waar wandelen niet mag.
    const forbidden = segments.some(({ tags: t }) => /^motorway/.test(t.highway || "") || t.motorroad === "yes" || t.foot === "no" || (/^(no|private)$/.test(t.access || "") && !/^(yes|designated|permissive)$/.test(t.foot || "")));
    return { coords, segments, forbidden };
  } finally {
    clearTimeout(t);
  }
}

function parseTags(str) {
  const o = {};
  for (const kv of String(str || "").split(" ")) { const i = kv.indexOf("="); if (i > 0) o[kv.slice(0, i)] = kv.slice(i + 1); }
  return o;
}

export async function findSights(b) {
  const box = `${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}`;
  const q = `[out:json][timeout:20];(nwr["tourism"~"^(viewpoint|attraction|artwork|museum|picnic_site)$"](${box});nwr["historic"]["name"](${box}););out center 300;`;
  const data = await overpass(q);
  const kind = { viewpoint: "Uitzichtpunt", artwork: "Kunstwerk", picnic_site: "Picknickplek", museum: "Museum" };
  return (data.elements || []).map((e) => ({ lat: e.lat ?? e.center?.lat, lon: e.lon ?? e.center?.lon, name: e.tags.name || kind[e.tags.tourism] || "Bezienswaardigheid" })).filter((s) => s.lat != null);
}

export async function routeBetween(points) {
  const r = await routeDetailed(points);
  if (r.forbidden) throw new Error("Geen toegelaten wandelweg.");
  return r.coords;
}

/** Wandelroutes (OSM-relaties) die over de aangetikte plek lopen. */
export async function routesAt(lat, lon, radius) {
  const q = `[out:json][timeout:15];way(around:${Math.round(radius)},${lat.toFixed(6)},${lon.toFixed(6)});rel(bw)["type"="route"]["route"~"^(hiking|foot|walking)$"];out tags bb;`;
  const data = await overpass(q);
  return (data.elements || []).filter((e) => e.tags).map((e) => ({
    id: "osm-" + e.id, osmId: e.id, source: "osm",
    name: e.tags.name || e.tags.ref || "Naamloze route",
    network: NETWORK[e.tags.network] || "", loop: e.tags.roundtrip === "yes" || undefined,
    distance: parseFloat(String(e.tags.distance || "").replace(",", ".")) * 1000 || null,
    color: e.tags.colour || null,
    center: e.bounds ? [(e.bounds.minlat + e.bounds.maxlat) / 2, (e.bounds.minlon + e.bounds.maxlon) / 2] : null
  }));
}

export async function geocode(q) {
  const url = `${CFG.geocoder}?format=json&limit=6&accept-language=nl&q=${encodeURIComponent(q)}`;
  const d = await fetchJSON(url);
  return d.map((p) => ({ name: p.display_name, lat: +p.lat, lon: +p.lon, bbox: p.boundingbox && p.boundingbox.map(Number) }));
}

/** Routes die de gemeenschap via GitHub heeft toegevoegd. */
export async function communityIndex() {
  try {
    const d = await fetchJSON("routes/index.json", { cache: "no-cache" }, 10000);
    return (d.routes || []).map((r) => ({ ...r, id: "com-" + r.id, source: "community" }));
  } catch {
    return [];
  }
}

export async function loadCommunityRoute(r) {
  const res = await fetch("routes/" + r.file);
  if (!res.ok) throw new Error("Kon gemeenschapsroute niet laden.");
  const g = parseGPX(await res.text(), r.name);
  return g.coords;
}

export function summarize(coords) {
  return { distance: length(coords), ...climb(coords), loop: isLoop(coords) };
}

// Startpunten (schatting): parking of vertrekpunt vlak bij een lokale bewegwijzerde route.
export async function findStarts(b) {
  b = b.pad(-0.15);
  const box = `${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}`;
  // Enkel parkings vlak bij de routes zelf ophalen: veel lichter dan alle parkings van het gebied.
  const q = `[out:json][timeout:25];
rel["type"="route"]["route"~"^(hiking|foot|walking)$"]["network"="lwn"](${box})->.r;
(nwr(around.r:120)["amenity"="parking"]["access"!~"^(private|no)$"];node(around.r:120)["highway"="trailhead"];)->.s;
.r out geom qt 60;
.s out center qt 300;`;
  const els = (await overpass(q)).elements || [];
  const spots = els.filter((e) => !e.members).map((e) => ({ pos: [e.lat ?? e.center?.lat, e.lon ?? e.center?.lon], trail: e.tags?.highway === "trailhead", routes: [] })).filter((s) => s.pos[0] != null);
  const fallback = [];
  for (const r of els.filter((e) => e.members)) {
    const lines = r.members.filter((m) => m.geometry).map((m) => m.geometry.filter(Boolean).map((p) => [p.lat, p.lon]));
    if (!lines.length || !lines[0].length) continue;
    const near = spots.filter((s) => lines.some((l) => l.some((p) => haversine(s.pos, p) < 150)));
    let best = near.find((s) => s.trail) || near.sort((x, y) => y.routes.length - x.routes.length)[0];
    if (!best) { // geen parking gevonden: neem het beginpunt van de route zelf
      const start = lines[0][0];
      best = fallback.find((s) => haversine(s.pos, start) < 100);
      if (!best) { best = { pos: start, trail: false, routes: [] }; fallback.push(best); }
    }
    const t = r.tags || {};
    const tagged = parseFloat(String(t.distance || "").replace(",", "."));
    const meters = tagged ? tagged * 1000 : lines.reduce((sum, l) => sum + l.slice(1).reduce((d, p, i) => d + haversine(l[i], p), 0), 0);
    if (meters >= 1000) best.routes.push({ symbol: t["osmc:symbol"], name: t.name || t.ref || "Wandelroute", color: t.colour || (t["osmc:symbol"] || "").split(":")[0] || "#4e6b66", km: meters / 1000, lines });
  }
  return [...spots, ...fallback].filter((s) => s.routes.length);
}

// Parkeerplaatsen binnen 250 m van een route.
export async function parkingNear(coords) {
  const lat = coords.map((c) => c[0]), lon = coords.map((c) => c[1]);
  const box = `${Math.min(...lat) - 0.003},${Math.min(...lon) - 0.004},${Math.max(...lat) + 0.003},${Math.max(...lon) + 0.004}`;
  const data = await overpass(`[out:json][timeout:20];nwr["amenity"="parking"]["access"!~"^(private|no)$"](${box});out center 300;`);
  const step = Math.max(1, Math.floor(coords.length / 400)), sample = coords.filter((_, i) => i % step === 0);
  return (data.elements || []).map((e) => ({ lat: e.lat ?? e.center?.lat, lon: e.lon ?? e.center?.lon, name: e.tags?.name || "Parking" }))
    .filter((p) => p.lat != null && sample.some((c) => haversine(c, [p.lat, p.lon]) < 250));
}
