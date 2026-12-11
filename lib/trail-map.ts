// The day map of a location trail (get_location_trail): a self-contained
// HTML page with Leaflet and OpenStreetMap tiles, shown in an iframe on the
// web (pages/places.tsx) and a WebView on the phone (More → Places). The
// route is a line, start / end are dots, and the places visited are pins.
// Where positions are missing (the phone wasn't reporting) the two ends are
// joined by a thin dashed line instead, so a straight jump across town isn't
// drawn as if it were the way taken (`trailSegments`).

export type TrailMapPoint = { latitude: number; longitude: number; at: string };
export type TrailMapPin = { latitude: number; longitude: number; label: string };

const LEAFLET = "https://unpkg.com/leaflet@1.9.4/dist";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** A gap longer than this in time and distance isn't drawn as the route. */
const GAP_MS = 3 * 60 * 1000;
const GAP_METERS = 1000;

function meters(a: TrailMapPoint, b: TrailMapPoint): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The trail as recorded stretches (drawn solid) and the gaps between them
 * (dashed): a gap is two points more than 3 minutes and 1 km apart. Repeated
 * points (the same moment twice) are dropped.
 */
export function trailSegments(points: TrailMapPoint[]): { runs: [number, number][][]; gaps: [number, number][][] } {
  const runs: [number, number][][] = [];
  const gaps: [number, number][][] = [];
  let prev: TrailMapPoint | null = null;
  for (const p of points) {
    if (prev && p.at === prev.at) continue;
    const ll: [number, number] = [p.latitude, p.longitude];
    if (!prev) runs.push([ll]);
    else if (Date.parse(p.at) - Date.parse(prev.at) > GAP_MS && meters(prev, p) > GAP_METERS) {
      gaps.push([[prev.latitude, prev.longitude], ll]);
      runs.push([ll]);
    } else runs[runs.length - 1].push(ll);
    prev = p;
  }
  return { runs: runs.filter((r) => r.length > 1), gaps };
}

/** `timeZone` labels the start / end dots in the household's local time. */
export function trailMapHtml(points: TrailMapPoint[], pins: TrailMapPin[], timeZone: string): string {
  const data = {
    line: points.map((p) => [p.latitude, p.longitude]),
    ...trailSegments(points),
    ends: points.length
      ? [points[0], points[points.length - 1]].map((p) => ({
          ll: [p.latitude, p.longitude],
          label: new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(p.at)),
        }))
      : [],
    pins: pins.map((p) => ({ ll: [p.latitude, p.longitude], label: esc(p.label) })),
  };
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="${LEAFLET}/leaflet.css">
<style>html,body,#m{height:100%;margin:0}.empty{font:14px -apple-system,sans-serif;color:#888;display:flex;align-items:center;justify-content:center;height:100%}</style>
</head><body><div id="m"></div>
<script src="${LEAFLET}/leaflet.js"></script>
<script>
var d=${JSON.stringify(data).replace(/</g, "\\u003c")};
var all=d.line.concat(d.pins.map(function(p){return p.ll}));
if(!all.length){document.getElementById("m").innerHTML='<div class="empty">Nothing recorded this day.</div>';}
else{
var m=L.map("m",{zoomControl:true,attributionControl:true});
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,attribution:"&copy; OpenStreetMap"}).addTo(m);
d.gaps.forEach(function(g){L.polyline(g,{color:"#735f55",weight:2,opacity:.6,dashArray:"4 8"}).addTo(m).bindTooltip("Not recorded");});
d.runs.forEach(function(r){L.polyline(r,{color:"#735f55",weight:4,opacity:.85}).addTo(m);});
d.pins.forEach(function(p){L.marker(p.ll).addTo(m).bindTooltip(p.label);});
d.ends.forEach(function(e,i){L.circleMarker(e.ll,{radius:6,color:"#fff",weight:2,fillColor:i?"#c0392b":"#2a5a45",fillOpacity:1}).addTo(m).bindTooltip((i?"End ":"Start ")+e.label);});
if(all.length===1)m.setView(all[0],15);else m.fitBounds(all,{padding:[24,24]});
}
</script></body></html>`;
}
