// Geometrie-hulpfuncties. Coördinaten zijn altijd [lat, lon, ele?].
const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

export function haversine(a, b) {
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Cumulatieve afstanden (m) per punt. */
export function cumulative(coords) {
  const out = new Array(coords.length);
  let d = 0;
  for (let i = 0; i < coords.length; i++) {
    if (i > 0) d += haversine(coords[i - 1], coords[i]);
    out[i] = d;
  }
  return out;
}

export function length(coords) {
  const c = cumulative(coords);
  return c.length ? c[c.length - 1] : 0;
}

/** Stijgen/dalen met een kleine drempel tegen GPS-ruis. */
export function climb(coords, threshold = 3) {
  let up = 0, down = 0, ref = null;
  for (const p of coords) {
    if (p[2] == null || Number.isNaN(p[2])) continue;
    if (ref == null) { ref = p[2]; continue; }
    const diff = p[2] - ref;
    if (diff >= threshold) { up += diff; ref = p[2]; }
    else if (diff <= -threshold) { down -= diff; ref = p[2]; }
  }
  return { up: Math.round(up), down: Math.round(down) };
}

export function isLoop(coords) {
  if (coords.length < 3) return false;
  return haversine(coords[0], coords[coords.length - 1]) < 250;
}

/** Lokale vlakke projectie rond een referentiepunt (meter). */
function project(p, ref) {
  const x = rad(p[1] - ref[1]) * R * Math.cos(rad(ref[0]));
  const y = rad(p[0] - ref[0]) * R;
  return [x, y];
}

/**
 * Dichtstbijzijnde punt op de lijn.
 * Zoekt rond `hint` (laatste bekende segment) zodat lussen/heen-en-terug correct blijven.
 * Geeft { dist, along, index } terug.
 */
export function nearestOnLine(coords, cum, pos, hint = null, window = 400) {
  let best = { dist: Infinity, along: 0, index: 0 };
  let from = 0, to = coords.length - 1;
  if (hint != null) { from = Math.max(0, hint - 30); to = Math.min(coords.length - 1, hint + window); }
  const all = hint == null ? [] : null; // eerste keer: alle kandidaten bijhouden
  const scan = (a, b) => {
    for (let i = a; i < b; i++) {
      const A = project(coords[i], pos), B = project(coords[i + 1], pos);
      const dx = B[0] - A[0], dy = B[1] - A[1];
      const len2 = dx * dx + dy * dy;
      let t = len2 ? -(A[0] * dx + A[1] * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = A[0] + t * dx, py = A[1] + t * dy;
      const d = Math.hypot(px, py);
      if (all) all.push({ dist: d, along: cum[i] + t * (cum[i + 1] - cum[i]), index: i });
      if (d < best.dist) best = { dist: d, along: cum[i] + t * (cum[i + 1] - cum[i]), index: i };
    }
  };
  scan(from, to);
  // Te ver van het venster? Dan de hele lijn doorzoeken.
  if (hint != null && best.dist > 80) scan(0, coords.length - 1);
  // Bij de eerste positie (bv. start van een lus = ook het einde) kies het vroegste punt dat even dichtbij ligt.
  if (all) { const first = all.find((c) => c.dist <= best.dist + 15); if (first) best = first; }
  return best;
}

/** Douglas-Peucker vereenvoudiging (tolerantie in meter). */
export function simplify(coords, tol = 5) {
  if (coords.length < 3) return coords.slice();
  const ref = coords[0];
  const pts = coords.map((c) => project(c, ref));
  const keep = new Uint8Array(coords.length);
  keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = 0, idx = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return coords.filter((_, i) => keep[i]);
}

/** Gelijkmatig verdeelde steekproef van n punten (voor hoogtedata). */
export function sample(coords, n) {
  if (coords.length <= n) return coords.map((c, i) => i);
  const out = [];
  for (let i = 0; i < n; i++) out.push(Math.round((i * (coords.length - 1)) / (n - 1)));
  return out;
}

export function bearing(a, b) {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Plak losse wegstukken (OSM-relatie) aan elkaar tot één doorlopende lijn. */
export function chainSegments(segments) {
  // Verbind stukken enkel als ze echt op elkaar aansluiten (< 60 m). Geen rechte lijnen over lege stukken:
  // van losse delen houden we de langste ononderbroken keten.
  const segs = segments.filter((s) => s.length > 1).map((s) => s.slice());
  const near = (a, b) => haversine(a, b) < 60;
  const chains = [];
  while (segs.length) {
    segs.sort((x, y) => length(y) - length(x));
    let line = segs.shift(), grew = true;
    while (grew && segs.length) {
      grew = false;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i], end = line[line.length - 1], start = line[0];
        if (near(end, s[0])) line = line.concat(s.slice(1));
        else if (near(end, s[s.length - 1])) line = line.concat(s.slice(0, -1).reverse());
        else if (near(start, s[s.length - 1])) line = s.slice(0, -1).concat(line);
        else if (near(start, s[0])) line = s.slice(1).reverse().concat(line);
        else continue;
        segs.splice(i, 1); grew = true; break;
      }
    }
    chains.push(line);
  }
  return chains.sort((x, y) => length(y) - length(x))[0] || [];
}

export function bounds(coords) {
  let s = 90, w = 180, n = -90, e = -180;
  for (const [la, lo] of coords) { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo); }
  return [[s, w], [n, e]];
}

// ---- Formattering (Nederlands) ----
export const km = (m, d = 1) => (m / 1000).toLocaleString("nl-BE", { minimumFractionDigits: d, maximumFractionDigits: d });

export function duration(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return `${h}:${String(m).padStart(2, "0")}`;
}

/** Geschatte wandeltijd in seconden. */
export function estimate(meters, up, cfg) {
  return (meters / 1000 / cfg.speedKmh) * 3600 + (up / 100) * cfg.minutesPer100mUp * 60;
}

/** Punt op afstand (m) en richting (graden) van p. */
export function destination(p, brg, dist) {
  const d = dist / R, b = rad(brg), la = rad(p[0]), lo = rad(p[1]);
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return [(la2 * 180) / Math.PI, (((lo2 * 180) / Math.PI + 540) % 360) - 180];
}

/** Haalt doodlopende uitstapjes (een straat in en via dezelfde weg terug) uit een route. */
function removeThin(coords, maxLen = 800) {
  const cum = cumulative(coords), out = [];
  const thin = (i, j) => { // ingesloten oppervlakte / lengte: bijna 0 bij heen-en-terug
    const k = 111320 * Math.cos((coords[i][0] * Math.PI) / 180);
    const xy = coords.slice(i, j + 1).map((c) => [(c[1] - coords[i][1]) * k, (c[0] - coords[i][0]) * 111320]);
    let a = 0;
    xy.forEach((p, n) => { const q = xy[(n + 1) % xy.length]; a += p[0] * q[1] - q[0] * p[1]; });
    return Math.abs(a / 2) / (cum[j] - cum[i]) < 20;
  };
  for (let i = 0; i < coords.length; i++) {
    out.push(coords[i]);
    let end = i;
    for (let j = i + 2; j < coords.length && cum[j] - cum[i] <= Math.min(maxLen, 0.6 * cum[cum.length - 1]); j++)
      if (cum[j] - cum[i] > 20 && haversine(coords[i], coords[j]) < 30 && thin(i, j)) end = j;
    i = end;
  }
  return out;
}

/** Knipt elk stuk weg dat meteen over dezelfde weg terugkeert, hoe lang ook (tot 40% van de route). */
function removeBacktracks(coords) {
  const max = 0.4 * length(coords), out = [];
  let cut = 0;
  for (const p of coords) {
    const top = out[out.length - 1], prev = out[out.length - 2];
    if (top && haversine(top, p) < 3) continue;
    if (prev && haversine(prev, p) < 8 && cut + haversine(top, p) * 2 <= max) { cut += haversine(top, p) * 2; out.pop(); continue; }
    cut = 0;
    out.push(p);
  }
  return out;
}
export const removeSpurs = (coords, maxLen = 2000) => removeThin(removeBacktracks(coords), maxLen);
