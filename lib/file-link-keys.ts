// Which S3 keys can get a signed /api/d link (lib/file-link.ts). Kept free
// of node imports so the browser can check a key before asking for a link.

/** A key /api/d may serve: under home/, no empty / dot segments. */
export function isLinkableKey(s3Key: string): boolean {
  if (typeof s3Key !== "string" || !s3Key.startsWith("home/")) return false;
  const parts = s3Key.split("/");
  if (parts.length < 3) return false;
  return parts.every((p) => p.length > 0 && p !== "." && p !== "..");
}

/**
 * Prefixes /api/files/link will sign for any home-users session: where
 * homeAttachment rows point (allow.group("home-users"), so the whole
 * group can already read them): app uploads under home/attachments/,
 * WhatsApp files Janet attached (home/messages/, home/agent-uploads/), and
 * doorbell snapshots (home/cameras/, homeCameraEvent / homeCameraVisitor).
 * Vault documents (home/documents/) are deliberately not here: those go
 * through the Duo-gated document routes.
 */
export const APP_LINK_PREFIXES = ["home/attachments/", "home/messages/", "home/agent-uploads/", "home/cameras/"] as const;

export function isAppLinkableKey(s3Key: string): boolean {
  return isLinkableKey(s3Key) && APP_LINK_PREFIXES.some((p) => s3Key.startsWith(p));
}

/**
 * The longest query string one GET /api/files/link may carry. The site's
 * firewall (Amplify's WAF, AWS core rule set: SizeRestrictions_QUERYSTRING)
 * answers a query over 2,048 bytes with a 403 before the app sees it, so a
 * day of camera snapshots in one request lost every link. Kept under it.
 */
export const FILE_LINK_QUERY_MAX = 1800;

/**
 * The query strings ("key=…&key=…") to ask /api/files/link for these keys,
 * each at most FILE_LINK_QUERY_MAX long and 100 keys (the route's cap).
 * A key too long for a batch of its own still gets one.
 */
export function fileLinkQueries(keys: string[], maxLen = FILE_LINK_QUERY_MAX, maxKeys = 100): string[] {
  const out: string[] = [];
  let parts: string[] = [];
  let len = 0;
  for (const k of [...new Set(keys)]) {
    const part = `key=${encodeURIComponent(k)}`;
    const add = (parts.length ? 1 : 0) + part.length;
    if (parts.length && (len + add > maxLen || parts.length >= maxKeys)) {
      out.push(parts.join("&"));
      parts = [];
      len = 0;
    }
    len += (parts.length ? 1 : 0) + part.length;
    parts.push(part);
  }
  if (parts.length) out.push(parts.join("&"));
  return out;
}
