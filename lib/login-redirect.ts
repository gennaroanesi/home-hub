// Send someone to the login page and back to where they were (a shared
// link: /finance/transactions?tx=…). Only same-site paths are followed.

/** "/login?next=<current page>" (just "/login" when there's nowhere to come back to). */
export function loginHref(current?: string): string {
  const here = current ?? (typeof window === "undefined" ? "" : `${window.location.pathname}${window.location.search}`);
  return here && here !== "/" && !here.startsWith("/login") ? `/login?next=${encodeURIComponent(here)}` : "/login";
}

/** Where to go after signing in: ?next when it's a path on this site, else home. */
export function afterLogin(next: unknown): string {
  const n = Array.isArray(next) ? next[0] : next;
  if (typeof n !== "string" || !n.startsWith("/") || n.startsWith("//") || n.startsWith("/\\") || n.startsWith("/login")) return "/";
  return n;
}
