// The day map of a location trail (get_location_trail): a self-contained
// HTML page with Leaflet and OpenStreetMap tiles, shown in an iframe on the
// web (pages/places.tsx) and a WebView on the phone (More → Places). The
// route is a line, start / end are dots, and the places visited are pins.

export type TrailMapPoint = { latitude: number; longitude: number; at: string };
export type TrailMapPin = { latitude: number; longitude: number; label: string };

const LEAFLET = "https://unpkg.com/leaflet@1.9.4/dist";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** `timeZone` labels the start / end dots in the household's local time. */
export function trailMapHtml(points: TrailMapPoint[], pins: TrailMapPin[], timeZone: string): string {
  const data = {
    line: points.map((p) => [p.latitude, p.longitude]),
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
if(d.line.length>1)L.polyline(d.line,{color:"#735f55",weight:4,opacity:.85}).addTo(m);
d.pins.forEach(function(p){L.marker(p.ll).addTo(m).bindTooltip(p.label);});
d.ends.forEach(function(e,i){L.circleMarker(e.ll,{radius:6,color:"#fff",weight:2,fillColor:i?"#c0392b":"#2a5a45",fillOpacity:1}).addTo(m).bindTooltip((i?"End ":"Start ")+e.label);});
if(all.length===1)m.setView(all[0],15);else m.fitBounds(all,{padding:[24,24]});
}
</script></body></html>`;
}
