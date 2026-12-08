// Bouwt routes/index.json op basis van alle GPX-bestanden in routes/.
// Wordt automatisch uitgevoerd door GitHub Actions (zie .github/workflows/routes.yml).
// Lokaal: node scripts/build-index.mjs
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, basename } from "node:path";

const DIR = new URL("../routes/", import.meta.url).pathname;
const R = 6371008.8, rad = (d) => (d * Math.PI) / 180;
const hav = (a, b) => {
  const s = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
};
const tag = (xml, t) => { const m = xml.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)); return m ? decode(m[1].trim()) : ""; };
const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

const files = (await readdir(DIR)).filter((f) => f.toLowerCase().endsWith(".gpx")).sort();
const routes = [];
const problems = [];

for (const file of files) {
  const xml = await readFile(join(DIR, file), "utf8");
  const pts = [];
  const re = /<(?:trkpt|rtept)\b[^>]*?lat="([-\d.]+)"[^>]*?lon="([-\d.]+)"[^>]*?(?:\/>|>([\s\S]*?)<\/(?:trkpt|rtept)>)/g;
  const re2 = /<(?:trkpt|rtept)\b[^>]*?lon="([-\d.]+)"[^>]*?lat="([-\d.]+)"[^>]*?(?:\/>|>([\s\S]*?)<\/(?:trkpt|rtept)>)/g;
  let m;
  while ((m = re.exec(xml))) pts.push([+m[1], +m[2], ele(m[3])]);
  if (!pts.length) while ((m = re2.exec(xml))) pts.push([+m[2], +m[1], ele(m[3])]);
  function ele(inner) { const e = inner && inner.match(/<ele>([-\d.]+)<\/ele>/); return e ? +e[1] : null; }

  if (pts.length < 2) { problems.push(`${file}: geen trackpunten`); continue; }
  let dist = 0, up = 0, ref = null;
  for (let i = 1; i < pts.length; i++) dist += hav(pts[i - 1], pts[i]);
  for (const p of pts) {
    if (p[2] == null) continue;
    if (ref == null) { ref = p[2]; continue; }
    if (p[2] - ref >= 3) { up += p[2] - ref; ref = p[2]; } else if (ref - p[2] >= 3) ref = p[2];
  }
  if (dist < 500 || dist > 300000) { problems.push(`${file}: onwaarschijnlijke lengte (${Math.round(dist)} m)`); continue; }
  const meta = xml.match(/<metadata>[\s\S]*?<\/metadata>/)?.[0] || xml;
  const keywords = tag(meta, "keywords");
  routes.push({
    id: basename(file, ".gpx"),
    file,
    name: tag(meta, "name") || tag(xml, "name") || basename(file, ".gpx"),
    desc: tag(meta, "desc").slice(0, 600),
    author: tag(meta, "author") ? tag(tag(meta, "author"), "name") : "",
    marked: (keywords.match(/bewegwijzering:(\w+)/) || [])[1] || "",
    distance: Math.round(dist),
    up: pts.some((p) => p[2] != null) ? Math.round(up) : null,
    loop: hav(pts[0], pts[pts.length - 1]) < 250,
    start: [+pts[0][0].toFixed(5), +pts[0][1].toFixed(5)],
    center: [
      +((Math.min(...pts.map((p) => p[0])) + Math.max(...pts.map((p) => p[0]))) / 2).toFixed(5),
      +((Math.min(...pts.map((p) => p[1])) + Math.max(...pts.map((p) => p[1]))) / 2).toFixed(5)
    ]
  });
}

await writeFile(join(DIR, "index.json"), JSON.stringify({ generated: new Date().toISOString(), routes }, null, 2) + "\n");
console.log(`${routes.length} routes in index.json`);
if (problems.length) { console.error("Overgeslagen:\n  " + problems.join("\n  ")); }
