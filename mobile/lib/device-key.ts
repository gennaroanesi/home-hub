// This phone's Face ID key for locks and the garage
// (../../lib/device-action-auth.ts). The Ed25519 private key lives in the
// iOS keychain behind Face ID (expo-secure-store requireAuthentication):
// reading it to sign an action shows the Face ID prompt, and it can't be
// read without a face match (a new Face ID enrollment on the phone wipes
// it, so it has to be set up again). The public key is registered once on
// the server with a Duo approval; the key id is kept in plain secure store.

import * as SecureStore from "expo-secure-store";
import { ed25519 } from "@noble/curves/ed25519";
import * as Device from "expo-device";

import { authedFetch } from "./authed-fetch";
import { WEB_BASE_URL } from "./web-api";
import { deviceActionMessage, fromBase64, toBase64, type DeviceAction } from "../../lib/device-action-auth";

const PRIVATE_KEY = "device_control_key_v1";
const KEY_ID = "device_control_key_id_v1";

export type FaceIdProof = { keyId: string; ts: number; signature: string };

/** The registered key's id, or null when this phone has none. */
export async function deviceKeyId(): Promise<string | null> {
  return SecureStore.getItemAsync(KEY_ID);
}

/** Forgets this phone's key locally (e.g. after the server stopped knowing it). */
export async function forgetDeviceKey(): Promise<void> {
  await Promise.all([SecureStore.deleteItemAsync(KEY_ID), SecureStore.deleteItemAsync(PRIVATE_KEY, { requireAuthentication: true }).catch(() => {})]);
}

/**
 * Makes a key, stores it behind Face ID and registers it (a Duo push to the
 * person's phone; the request waits for it). Throws with the server's reason.
 */
export async function setUpDeviceKey(): Promise<void> {
  const priv = ed25519.utils.randomPrivateKey();
  const publicKey = toBase64(ed25519.getPublicKey(priv));
  const name = Device.deviceName || Device.modelName || "Phone";
  const res = await authedFetch(`${WEB_BASE_URL}/api/devices/face-id-key`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey, name }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.key?.id) throw new Error(data?.error ?? `HTTP ${res.status}`);
  await SecureStore.setItemAsync(PRIVATE_KEY, toBase64(priv), {
    requireAuthentication: true,
    authenticationPrompt: "Save Face ID for locks and the garage",
    keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
  });
  await SecureStore.setItemAsync(KEY_ID, data.key.id);
}

/**
 * Signs an action after Face ID. null when cancelled or the key is gone
 * (the caller falls back to Duo).
 */
export async function signDeviceAction(action: Omit<DeviceAction, "ts">, prompt: string): Promise<FaceIdProof | null> {
  const keyId = await deviceKeyId();
  if (!keyId) return null;
  let b64: string | null = null;
  try {
    b64 = await SecureStore.getItemAsync(PRIVATE_KEY, { requireAuthentication: true, authenticationPrompt: prompt });
  } catch {
    return null; // cancelled, or Face ID failed
  }
  if (!b64) return null;
  const ts = Date.now();
  const sig = ed25519.sign(new TextEncoder().encode(deviceActionMessage({ ...action, ts })), fromBase64(b64));
  return { keyId, ts, signature: toBase64(sig) };
}
