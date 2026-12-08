// GPX inlezen en wegschrijven.

export function parseGPX(text, fallbackName = "Geïmporteerde route") {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("Dit is geen geldig GPX-bestand.");
  const pick = (sel) => Array.from(doc.getElementsByTagName(sel));
  let pts = pick("trkpt");
  if (!pts.length) pts = pick("rtept");
  if (!pts.length) throw new Error("Geen spoor of route gevonden in het GPX-bestand.");
  const coords = [];
  const times = [];
  for (const p of pts) {
    const lat = parseFloat(p.getAttribute("lat"));
    const lon = parseFloat(p.getAttribute("lon"));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const eleEl = p.getElementsByTagName("ele")[0];
    const ele = eleEl ? parseFloat(eleEl.textContent) : undefined;
    coords.push(Number.isFinite(ele) ? [lat, lon, ele] : [lat, lon]);
    const t = p.getElementsByTagName("time")[0];
    if (t) times.push(t.textContent);
  }
  const nameEl = doc.querySelector("metadata > name") || doc.querySelector("trk > name") || doc.querySelector("rte > name");
  const descEl = doc.querySelector("metadata > desc") || doc.querySelector("trk > desc") || doc.querySelector("rte > desc");
  return {
    name: (nameEl && nameEl.textContent.trim()) || fallbackName,
    desc: (descEl && descEl.textContent.trim()) || "",
    coords,
    times
  };
}

const esc = (s) => String(s ?? "").replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));

export function toGPX(route, times = null) {
  const pts = route.coords
    .map((c, i) => {
      const ele = c[2] != null ? `<ele>${c[2].toFixed(1)}</ele>` : "";
      const t = times && times[i] ? `<time>${new Date(times[i]).toISOString()}</time>` : "";
      return `      <trkpt lat="${c[0].toFixed(6)}" lon="${c[1].toFixed(6)}">${ele}${t}</trkpt>`;
    })
    .join("\n");
  const keywords = [route.marked ? `bewegwijzering:${route.marked}` : "", "wandelvrij"].filter(Boolean).join(",");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Wandelvrij" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${esc(route.name)}</name>
    <desc>${esc(route.desc)}</desc>
    <keywords>${esc(keywords)}</keywords>
  </metadata>
  <trk>
    <name>${esc(route.name)}</name>
    <type>hiking</type>
    <trkseg>
${pts}
    </trkseg>
  </trk>
</gpx>
`;
}

export function slug(s) {
  return String(s || "route")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "route";
}
