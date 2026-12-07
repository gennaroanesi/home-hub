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
