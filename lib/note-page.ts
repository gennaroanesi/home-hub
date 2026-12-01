// "Page" notes: a note whose content is a self-contained HTML page (like a
// Claude artifact: HTML + CSS + JS, libraries from a CDN), shown in a
// sandboxed frame (web: iframe sandbox="allow-scripts", no same-origin; phone:
// a WebView) with saved widget state. The frame can't reach the app, its
// login or any household data; the only thing it can do is save its own
// state, through a small bridge injected ahead of the page:
//
// - `localStorage` (and `sessionStorage`) are replaced by an in-memory store
//   seeded from the note's saved state; every write to localStorage is sent
//   to the app, which saves it on the note (`homeNote.pageState`). So an
//   artifact that already keeps its state in localStorage just works.
// - `window.hh.state` is the saved state object, `hh.save(obj)` replaces it,
//   for pages written for this.
// - The page's height is reported so the frame can fit it.
//
// A Content-Security-Policy keeps scripts, styles and fonts to inline code and
// the usual CDNs, and network calls to those CDNs only.

export const NOTE_FORMATS = ["MARKDOWN", "PAGE"] as const;
export type NoteFormat = (typeof NOTE_FORMATS)[number];

/** A page is stored in the note row itself (DynamoDB caps an item at 400 KB). */
export const MAX_PAGE_BYTES = 350_000;
/** Saved widget state, as JSON. */
export const MAX_PAGE_STATE_BYTES = 100_000;

export const PAGE_CDNS = ["https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net", "https://unpkg.com", "https://cdn.tailwindcss.com", "https://code.jquery.com"];

export function isPageNote(n: { format?: string | null } | null | undefined): boolean {
  return n?.format === "PAGE";
}

export function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** Why this HTML can't be a page note, or null. */
export function pageProblem(html: string): string | null {
  if (!html.trim()) return "The page is empty";
  if (!/<[a-z!][^>]*>/i.test(html)) return "That doesn't look like HTML";
  const n = byteLength(html);
  if (n > MAX_PAGE_BYTES) return `The page is ${Math.round(n / 1000)} KB; the most a note holds is ${MAX_PAGE_BYTES / 1000} KB`;
  return null;
}

/** The saved state as a plain object (stored as JSON; any other shape reads as {}). */
export function parsePageState(raw: unknown): Record<string, unknown> {
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return {};
    }
  }
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Text for search and previews: no tags, scripts or styles. */
export function pageText(html: string): string {
  return html
    .replace(/<(script|style|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** The page's <title>, if it has one. */
export function pageTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? pageText(m[1]) || null : null;
}

const CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${PAGE_CDNS.join(" ")}`,
  `style-src 'unsafe-inline' ${PAGE_CDNS.join(" ")} https://fonts.googleapis.com`,
  `font-src data: ${PAGE_CDNS.join(" ")} https://fonts.gstatic.com`,
  "img-src data: blob: https:",
  "media-src data: blob: https:",
  `connect-src ${PAGE_CDNS.join(" ")}`,
].join("; ");

/**
 * The bridge, run before the page. `post` is how it talks to the app: the
 * web frame posts to its parent window, the phone's WebView to
 * ReactNativeWebView. Messages: {hh: "state", state} and {hh: "height", height}.
 */
function bridgeScript(state: Record<string, unknown>, target: "web" | "phone"): string {
  const post =
    target === "web"
      ? "function post(m){try{parent.postMessage(m,'*')}catch(e){}}"
      : "function post(m){try{window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify(m))}catch(e){}}";
  // JSON in a <script>: escape "<" so "</script>" in a value can't end it.
  const seed = JSON.stringify(state).replace(/</g, "\\u003c");
  return `<script>(function(){
${post}
var saved=${seed};
var ls=(saved&&typeof saved.__localStorage==='object'&&saved.__localStorage)||{};
var timer=null;
function flush(){timer=null;post({hh:'state',state:saved});}
function queue(){if(!timer)timer=setTimeout(flush,400);}
function makeStore(data,persist){var s={
getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(data,k)?data[k]:null;},
setItem:function(k,v){data[String(k)]=String(v);if(persist){saved.__localStorage=data;queue();}},
removeItem:function(k){delete data[String(k)];if(persist){saved.__localStorage=data;queue();}},
clear:function(){for(var k in data)delete data[k];if(persist){saved.__localStorage=data;queue();}},
key:function(i){return Object.keys(data)[i]||null;}};
Object.defineProperty(s,'length',{get:function(){return Object.keys(data).length;}});return s;}
try{Object.defineProperty(window,'localStorage',{value:makeStore(ls,true),configurable:true});}catch(e){}
try{Object.defineProperty(window,'sessionStorage',{value:makeStore({},false),configurable:true});}catch(e){}
window.hh={state:saved,save:function(obj){if(obj&&typeof obj==='object'){var keep=saved.__localStorage;saved=obj;if(keep)saved.__localStorage=keep;window.hh.state=saved;}queue();}};
var lastH=0;function size(){var h=Math.ceil(Math.max(document.documentElement.scrollHeight,document.body?document.body.scrollHeight:0));if(Math.abs(h-lastH)>2){lastH=h;post({hh:'height',height:h});}}
window.addEventListener('load',size);
try{new ResizeObserver(size).observe(document.documentElement);}catch(e){setInterval(size,1000);}
document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(a&&!a.target&&/^https?:/i.test(a.getAttribute('href')||'')){a.target='_blank';a.rel='noopener noreferrer';}},true);
})();</script>`;
}

/** The full document for the frame: CSP + bridge, then the page as written. */
export function pageDocument(html: string, state: Record<string, unknown>, target: "web" | "phone"): string {
  const head = `<meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="viewport" content="width=device-width, initial-scale=1">${bridgeScript(state, target)}`;
  // Put it first in <head> when there is one, so it runs before the page's own scripts.
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${head}`);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  return `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${html}</body></html>`;
}

/** A state message from the frame, checked: {hh:"state", state} within the size cap. Null otherwise. */
export function stateFromMessage(data: unknown): Record<string, unknown> | null {
  let d = data;
  if (typeof d === "string") {
    try {
      d = JSON.parse(d);
    } catch {
      return null;
    }
  }
  if (!d || typeof d !== "object" || (d as { hh?: unknown }).hh !== "state") return null;
  const state = (d as { state?: unknown }).state;
  if (!state || typeof state !== "object" || Array.isArray(state)) return null;
  if (byteLength(JSON.stringify(state)) > MAX_PAGE_STATE_BYTES) return null;
  return state as Record<string, unknown>;
}

/** A height message from the frame, or null. */
export function heightFromMessage(data: unknown): number | null {
  let d = data;
  if (typeof d === "string") {
    try {
      d = JSON.parse(d);
    } catch {
      return null;
    }
  }
  if (!d || typeof d !== "object" || (d as { hh?: unknown }).hh !== "height") return null;
  const h = Number((d as { height?: unknown }).height);
  return Number.isFinite(h) && h > 0 ? Math.min(h, 20000) : null;
}
