// How a phone proves Face ID for a HIGH-sensitivity device action (locks,
// the garage) to /api/devices/control. Pure: shared by the phone (signs)
// and the server (verifies, lib/device-keys-server.ts).
//
// The phone keeps an Ed25519 private key in the iOS keychain behind Face ID
// (expo-secure-store requireAuthentication: reading it needs a face match).
// Its public key was registered once with a Duo approval
// (/api/devices/face-id-key). A HIGH action sends a signature over
// deviceActionMessage; the server checks it against that person's keys,
// within FACE_ID_MAX_AGE_MS. No key (or Face ID unavailable) falls back to a
// Duo push, like the web.

export const FACE_ID_MAX_AGE_MS = 60_000;

export interface DeviceAction {
  username: string; // the signed-in Cognito username
  entityId: string;
  service: string;
  serviceData?: Record<string, unknown> | null;
  ts: number; // ms since epoch, when signed
}

/** Object keys sorted at every level, so both sides serialize the same way. */
function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as Record<string, unknown>)
        .sort()
        .map((k) => [k, stable((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

/** The exact text signed. */
export function deviceActionMessage(a: DeviceAction): string {
  return ["home-hub-device-action-v1", a.username, a.entityId, a.service, JSON.stringify(stable(a.serviceData ?? {})), String(a.ts)].join("\n");
}

/** Why a signed action's time is unacceptable, or null when it's fine. */
export function staleReason(ts: number, now = Date.now()): string | null {
  if (!Number.isFinite(ts)) return "missing time";
  if (ts > now + 10_000) return "signed in the future";
  if (now - ts > FACE_ID_MAX_AGE_MS) return "signature expired";
  return null;
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
