// A link to the web app (home.cristinegennaro.com/...) → the phone app's
// screen for it, so a shared link (components/share-link.tsx) opens in the
// app: iOS hands the app the URL (Universal Links, applinks: in
// mobile/app.json + /.well-known/apple-app-site-association), and
// mobile/app/+native-intent.tsx asks this where to go. null = the app has
// no screen for it (opens Home). Pure, shared by web (tests) and phone.

import { parseWardrobeRoute } from "./wardrobe-route";

export const WEB_HOST = "home.cristinegennaro.com";

const FINANCE_SCREENS = new Set([
  "accounts",
  "budget",
  "cash-flow",
  "categories",
  "goals",
  "groups",
  "investment-changes",
  "invoices",
  "net-worth",
  "paychecks",
  "review",
  "rules",
  "scheduled",
  "tax-outlook",
  "transactions",
]);

const enc = encodeURIComponent;
const withQuery = (path: string, q: Record<string, string | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `${path}?${s}` : path;
};

/** The app route for a web path + query ("/inventory?item=abc" → "/more/inventory/abc"). */
export function appRouteForWebPath(pathAndQuery: string): string | null {
  let url: URL;
  try {
    url = new URL(pathAndQuery, `https://${WEB_HOST}`);
  } catch {
    return null;
  }
  const q = (k: string) => url.searchParams.get(k) ?? undefined;
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const [a, b] = parts;

  switch (a) {
    case undefined:
      return "/";
    case "finance": {
      if (!b) return "/finance";
      if (b === "transactions") {
        const period = q("period") ?? q("month");
        return withQuery("/finance/transactions", {
          tx: q("tx"),
          // One schedule's payments, all dates (the phone shows it as a chip).
          schedule: q("tx") ? undefined : q("schedule"),
          accountId: q("account")?.split(",")[0],
          categories: q("category"),
          uncategorized: q("uncategorized"),
          ledger: q("ledger"),
          month: period && /^\d{4}-\d{2}$/.test(period) ? period : undefined,
        });
      }
      if (b === "invoices") return withQuery("/more/invoices", { invoice: q("invoice") });
      if (b === "scheduled")
        return withQuery("/finance/scheduled", { schedule: q("schedule"), ledger: q("ledger"), cat: q("cat"), type: q("type"), pays: q("pays") });
      if (b === "groups") return withQuery("/finance/groups", { id: q("group") });
      if (b === "accounts" && parts[2]) return withQuery("/finance/account", { id: parts[2] });
      if (b === "loans" && parts[2]) return withQuery("/finance/loan", { id: parts[2] });
      return FINANCE_SCREENS.has(b) ? `/finance/${b}` : "/finance";
    }
    case "invoices":
      return withQuery("/more/invoices", { invoice: q("invoice") });
    case "cameras":
      return withQuery("/more/cameras", { event: q("event"), tab: q("tab") });
    case "places":
      return withQuery("/more/places", { trail: q("trail"), day: q("day") });
    case "inventory":
      return q("item") ? `/more/inventory/${enc(q("item")!)}` : "/more/inventory";
    case "documents":
      return q("doc") ? `/more/documents/${enc(q("doc")!)}` : "/more/documents";
    case "contacts":
      return q("person") ? `/more/contacts/${enc(q("person")!)}` : withQuery("/more/contacts", { tab: q("tab") });
    case "admin":
      if (b === "people") return withQuery("/more/household", { person: q("person") });
      if (b === "calendar-feeds") return "/more/calendar-feeds";
      if (b === "settings") return "/more/settings";
      if (b === "janet-messages") return withQuery("/more/janet-messages", { show: q("show"), days: q("days") });
      if (b === "usage") return withQuery("/more/usage", { days: q("days"), person: q("person") });
      return null;
    case "checklists":
      return q("open") ? `/more/checklists/${enc(q("open")!)}` : withQuery("/more/checklists", { tab: q("tab") });
    case "trips":
      // "new" is the web's create form, not a trip.
      return b && b !== "new" ? `/more/trips/${enc(b)}` : "/more/trips";
    case "wardrobe": {
      const r = parseWardrobeRoute(parts.slice(1), Object.fromEntries(url.searchParams));
      if (r.view === "TRIPS" && r.tripId) return withQuery(`/more/wardrobe/trip/${enc(r.tripId)}`, { personId: r.personId || undefined });
      return withQuery("/more/wardrobe", { item: q("item"), person: r.personId || undefined, tab: r.view === "CLOSET" ? undefined : r.view.toLowerCase() });
    }
    case "calendar":
      return withQuery("/calendar", { event: q("event") });
    case "tasks":
      return withQuery("/more/tasks", { task: q("task") });
    case "week":
      return withQuery("/week", { week: q("week") });
    case "agent":
      return withQuery("/agent", { c: q("c") });
    case "health":
      return "/more/health";
    case "shopping":
      return "/more/shopping";
    case "notes":
      return q("note") ? `/more/notes/${enc(q("note")!)}` : "/more/notes";
    case "reminders":
      return "/more/reminders";
    case "devices":
      return "/more/home";
    case "security":
      return "/more/security";
    case "map":
      return withQuery("/more/map", { floor: q("floor"), room: q("room") });
    case "attachments":
      return withQuery("/more/attachments", { q: q("q"), type: q("type") });
    case "photos":
      return withQuery("/more/photos", { album: q("album"), person: q("person"), from: q("from"), to: q("to"), favorites: q("favorites") });
    case "albums":
      return b ? `/more/photos/album/${enc(b)}` : "/more/photos?tab=albums";
    default:
      return null;
  }
}

/**
 * What the app should open for a URL it was handed: a web link → its
 * screen (Home when there's none); anything else (the app's own homehub://
 * links, notifications) unchanged.
 */
export function appPathForIncomingUrl(path: string): string {
  const m = /^https?:\/\/([^/?#]+)(.*)$/i.exec(path);
  if (!m) return path;
  if (m[1].toLowerCase() !== WEB_HOST) return "/";
  return appRouteForWebPath(m[2] || "/") ?? "/";
}

/**
 * Where tapping a push opens in the app (mobile NotificationTapHandler):
 * its `data.url` (every sender sets one, `ExpoPushMessage`), mapped like any
 * web link. A camera push without one still opens its event. null = stay.
 */
export function notificationTapPath(data: unknown): string | null {
  const d = (data && typeof data === "object" ? data : {}) as { url?: unknown; kind?: unknown; eventId?: unknown };
  let url = typeof d.url === "string" && d.url ? d.url : null;
  if (!url && d.kind === "camera" && typeof d.eventId === "string") url = `/cameras?event=${enc(d.eventId)}`;
  if (!url) return null;
  // A push's link is a web path ("/cameras?event=…"), not an app route.
  const path = /^https?:/i.test(url) ? appPathForIncomingUrl(url) : appRouteForWebPath(url);
  return path && path !== "/" ? path : null;
}
