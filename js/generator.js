import { removeSpurs, length } from "./geo.js";
// Routegenerator: maakt automatisch een lus of een route naar een bestemming langs wandelpaden.
// Werkwijze: we leggen tussenpunten rond je startpunt (lus) of naast de rechte lijn (omweg),
// laten BRouter er een wandelroute door berekenen, passen de afstand bij tot ze klopt,
// en beoordelen elke variant op ondergrond, natuur en overlap. De beste komt bovenaan.
import * as G from "./geo.js";
import { routeDetailed } from "./services.js";

const PAVED = new Set(["asphalt", "concrete", "concrete:plates", "concrete:lanes", "paving_stones", "sett", "cobblestone", "unhewn_cobblestone", "paved", "metal", "chipseal"]);
const UNPAVED = new Set(["unpaved", "gravel", "fine_gravel", "compacted", "ground", "dirt", "earth", "grass", "sand", "mud", "woodchips", "pebblestone", "rock", "grass_paver", "wood"]);
const NATURE_WAYS = new Set(["path", "track", "footway", "bridleway", "pedestrian", "steps"]);
const BUSY = new Set(["primary", "secondary", "tertiary", "primary_link", "secondary_link", "tertiary_link", "trunk"]);
const PAVED_BY_DEFAULT = new Set(["residential", "unclassified", "living_street", "service", "tertiary", "secondary", "primary", "cycleway", "pedestrian"]);

/** Is een stuk verhard? 1 = ja, 0 = nee, 0.5 = onbekend */
function pavedness(t) {
  if (t.surface) return PAVED.has(t.surface) ? 1 : UNPAVED.has(t.surface) ? 0 : 0.5;
  if (t.tracktype) return t.tracktype === "grade1" ? 1 : 0;
  if (t.highway === "track" || t.highway === "path" || t.highway === "bridleway") return 0;
  if (PAVED_BY_DEFAULT.has(t.highway)) return 1;
  return 0.5;
}

/** Analyse van een berekende route: ondergrond, natuur, drukke wegen, dubbele stukken. */
export function analyse(route) {
  const total = route.segments.reduce((s, x) => s + x.dist, 0) || G.length(route.coords) || 1;
  let paved = 0, unpaved = 0, nature = 0, busy = 0;
  for (const s of route.segments) {
    const p = pavedness(s.tags);
    paved += p * s.dist;
    unpaved += (1 - p) * s.dist;
    if (NATURE_WAYS.has(s.tags.highway)) nature += s.dist;
    if (BUSY.has(s.tags.highway)) busy += s.dist;
  }
  const known = route.segments.length > 0;
  // Overlap: stukken die je twee keer loopt (heen en terug op hetzelfde pad)
  const seen = new Map();
  let overlap = 0;
  const c = route.coords;
  for (let i = 1; i < c.length; i++) {
    const m = [(c[i - 1][0] + c[i][0]) / 2, (c[i - 1][1] + c[i][1]) / 2];
    const key = `${Math.round(m[0] / 0.00025)}:${Math.round(m[1] / 0.0004)}`;
    const prev = seen.get(key);
    if (prev != null && i - prev > 6) overlap += G.haversine(c[i - 1], c[i]);
    else if (prev == null) seen.set(key, i);
  }
  const length = G.length(c);
  return {
    length,
    up: G.climb(c).up,
    paved: known ? paved / total : null,
    unpaved: known ? unpaved / total : null,
    nature: known ? nature / total : null,
    busy: known ? busy / total : null,
    overlap: overlap / (length || 1)
  };
}

export function score(a, o) {
  let s = 0;
  if (o.targetMeters) s -= 2.5 * Math.abs(a.length - o.targetMeters) / o.targetMeters;
  if (a.paved != null) {
    if (o.surface === "paved") s += 1.5 * a.paved;
    else if (o.surface === "unpaved") s += 1.5 * a.unpaved;
    else if (o.surface === "mixed") s += 1.5 * (1 - Math.abs(a.unpaved - 0.5) * 2);
  }
  if (o.style === "scenic" || o.style === "nature") {
    if (a.nature != null) s += (o.style === "nature" ? 2.6 : 1.2) * a.nature - 1.5 * a.busy + 0.3 * a.unpaved;
    s -= 1.2 * a.overlap;
  } else {
    s -= 0.6 * a.overlap;
    if (!o.loop && o.directMeters) s -= 1.5 * (a.length / o.directMeters - 1); // zo kort mogelijk
  }
  return s;
}

const winding = 1.3; // wandelpaden zijn niet recht

async function refine(build, firstR, target, onTry, deadline = Infinity) {
  let r = firstR, best = null;
  for (let i = 0; i < 3; i++) {
    if (best && Date.now() > deadline) break;
    let route;
    try { route = await routeDetailed(build(r)); } catch { r *= 0.85; continue; }
    onTry && onTry();
    const len = G.length(route.coords);
    if (!best || Math.abs(len - target) < Math.abs(best.len - target)) best = { route, len };
    if (Math.abs(len - target) / target < 0.1) break;
    r *= Math.max(0.5, Math.min(1.8, target / len));
  }
  return best && best.route;
}

/**
 * opts: { start:[lat,lon], end?:[lat,lon], loop:boolean, km:number, surface:'any'|'paved'|'unpaved'|'mixed',
 *         style:'scenic'|'fast', variants:number, seed:number }
 * Geeft een gesorteerde lijst varianten terug: { coords, stats, score }.
 */
export async function generate(opts, progress = () => {}) {
  const variants = opts.variants || 4;
  const out = [];
  const rnd = mulberry(opts.seed || Date.now());
  const deadline = Date.now() + (opts.maxSeconds || 25) * 1000;
  let tries = 0, done = 0;
  const tick = () => ++tries;
  const run = (tasks) => pool(tasks, 2, deadline, () => progress(++done, variants));

  if (opts.loop) {
    const target = opts.km * 1000;
    const N = 4; // vierhoek: start + 3 tussenpunten
    const perim = 2 * N * Math.sin(Math.PI / N); // omtrek per straal
    const base = rnd() * 360;
    const tasks = [];
    for (let v = 0; v < variants; v++) {
      const theta = base + (v * 360) / variants + (rnd() - 0.5) * 30;
      const squash = 0.75 + rnd() * 0.5; // vorm wat variëren
      const build = (r) => {
        const centre = G.destination(opts.start, theta, r);
        const pts = [opts.start];
        for (let k = 1; k < N; k++) {
          const ang = theta + 180 + (k * 360) / N;
          pts.push(G.destination(centre, ang, r * (k % 2 ? squash : 1)));
        }
        pts.push(opts.start);
        return pts;
      };
      tasks.push(() => refine(build, target / (winding * perim), target, tick, deadline));
    }
    for (const route of await run(tasks)) if (route) out.push(route);
  } else {
    const direct = G.haversine(opts.start, opts.end);
    const target = opts.km ? opts.km * 1000 : null;
    if (!target || target < direct * 1.25) {
      // Rechtstreeks: BRouter geeft tot 4 alternatieven.
      const tasks = [0, 1, 2, 3].slice(0, Math.max(2, variants)).map((alt) => async () => {
        try { const r = await routeDetailed([opts.start, opts.end], { alt }); tick(); return r; } catch { return null; }
      });
      for (const r of await run(tasks)) if (r) out.push(r);
    } else {
      // Met omweg: een tussenpunt naast de rechte lijn, links of rechts.
      const brg = G.bearing(opts.start, opts.end);
      const mid = G.destination(opts.start, brg, direct / 2);
      const tasks = [];
      for (let v = 0; v < variants; v++) {
        const side = v % 2 ? 90 : -90;
        const along = (rnd() - 0.5) * direct * 0.4;
        const build = (h) => [opts.start, G.destination(G.destination(mid, brg, along), brg + side, h), opts.end];
        const h0 = Math.sqrt(Math.max(0, (target / winding / 2) ** 2 - (direct / 2) ** 2));
        tasks.push(() => refine(build, h0 * (0.8 + rnd() * 0.4), target, tick, deadline));
      }
      for (const r of await run(tasks)) if (r) out.push(r);
    }
    opts.directMeters = direct * winding;
  }

  const o = { ...opts, targetMeters: opts.km ? opts.km * 1000 : null };
  // Dubbele varianten (bijna dezelfde paden) weglaten.
  const kept = [];
  for (const r of out.filter((x) => !x.forbidden)) {
    const cells = cellSet(r.coords);
    if (kept.some((k) => similarity(k.cells, cells) > 0.8)) continue;
    const stats = analyse(r);
    stats.length = length(removeSpurs(r.coords));
    kept.push({ coords: removeSpurs(r.coords), stats, score: score(stats, o), cells });
  }
  // Bij "mooiste" vallen varianten met veel drukke weg af, als er betere zijn.
  if ((opts.style === "scenic" || opts.style === "nature") && kept.some((v) => (v.stats.busy || 0) < 0.1)) kept.splice(0, kept.length, ...kept.filter((v) => (v.stats.busy || 0) < 0.1));
  kept.forEach((k) => delete k.cells);
  kept.sort((a, b) => b.score - a.score);
  kept.timedOut = Date.now() > deadline;
  return kept;
}

export function cellSet(c) {
  const s = new Set();
  for (const p of c) s.add(`${Math.round(p[0] / 0.0005)}:${Math.round(p[1] / 0.0008)}`);
  return s;
}
export function similarity(a, b) {
  let inter = 0;
  for (const k of a) if (b.has(k)) inter++;
  return inter / Math.max(1, Math.min(a.size, b.size));
}

async function pool(tasks, n, deadline = Infinity, onDone = () => {}) {
  const res = new Array(tasks.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, async () => {
    while (i < tasks.length && Date.now() < deadline) { const k = i++; res[k] = await tasks[k](); onDone(); }
  }));
  return res;
}

function mulberry(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
