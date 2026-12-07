// The phones' Face ID keys for device control (lib/device-action-auth.ts):
// public keys in Secrets Manager `home-hub/device-keys`, so nobody signed in
// can add one through the data API; only /api/devices/face-id-key writes it,
// after a Duo approval. Server only.

import { createPublicKey, randomUUID, verify } from "node:crypto";
import {
  CreateSecretCommand,
  GetSecretValueCommand,
  PutSecretValueCommand,
  ResourceNotFoundException,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";

import { deviceActionMessage, fromBase64, staleReason, type DeviceAction } from "./device-action-auth";

export const DEVICE_KEYS_SECRET = "home-hub/device-keys";

export interface DeviceKey {
  id: string;
  username: string; // Cognito username it acts for
  publicKey: string; // raw 32-byte Ed25519 key, base64
  name: string; // "Gennaro's iPhone"
  createdAt: string;
}

const secretName = () => process.env.DEVICE_KEYS_SECRET_NAME || DEVICE_KEYS_SECRET;

export async function readDeviceKeys(): Promise<DeviceKey[]> {
  try {
    const res = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: secretName() }));
    const v = JSON.parse(res.SecretString ?? "{}") as { keys?: DeviceKey[] };
    return Array.isArray(v.keys) ? v.keys : [];
  } catch (err) {
    if (err instanceof ResourceNotFoundException) return [];
    throw err;
  }
}

async function writeDeviceKeys(keys: DeviceKey[]): Promise<void> {
  const sm = new SecretsManagerClient({});
  const SecretString = JSON.stringify({ keys });
  try {
    await sm.send(new PutSecretValueCommand({ SecretId: secretName(), SecretString }));
  } catch (err) {
    if (!(err instanceof ResourceNotFoundException)) throw err;
    await sm.send(new CreateSecretCommand({ Name: secretName(), SecretString, Description: "Home Hub: phones' Face ID public keys for locks / garage (device control)" }));
  }
}

/** A raw Ed25519 public key, base64, or why not. */
export function publicKeyProblem(b64: unknown): string | null {
  if (typeof b64 !== "string") return "publicKey required";
  try {
    if (fromBase64(b64).length !== 32) return "publicKey must be a 32-byte Ed25519 key";
    toKeyObject(b64);
    return null;
  } catch {
    return "publicKey isn't a valid Ed25519 key";
  }
}

function toKeyObject(b64: string) {
  const x = Buffer.from(b64, "base64").toString("base64url");
  return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" });
}

/** Adds a phone's key for a person; the same key again replaces it. */
export async function addDeviceKey(username: string, publicKey: string, name: string): Promise<DeviceKey> {
  const keys = await readDeviceKeys();
  const key: DeviceKey = { id: randomUUID(), username, publicKey, name: name.slice(0, 80) || "Phone", createdAt: new Date().toISOString() };
  await writeDeviceKeys([...keys.filter((k) => k.publicKey !== publicKey), key]);
  return key;
}

/** Removes one of the person's own keys; false when it isn't theirs. */
export async function removeDeviceKey(username: string, id: string): Promise<boolean> {
  const keys = await readDeviceKeys();
  const next = keys.filter((k) => !(k.id === id && k.username === username));
  if (next.length === keys.length) return false;
  await writeDeviceKeys(next);
  return true;
}

export interface FaceIdProof {
  keyId: string;
  ts: number;
  signature: string; // base64
}

/** Checks a phone's signed action; null when it's good, else why not. Pure apart from the keys passed in. */
export function checkFaceIdProof(action: Omit<DeviceAction, "ts">, proof: FaceIdProof, keys: DeviceKey[], now = Date.now()): string | null {
  const key = keys.find((k) => k.id === proof?.keyId);
  if (!key || key.username !== action.username) return "This phone's Face ID key isn't registered; set it up again.";
  const stale = staleReason(Number(proof.ts), now);
  if (stale) return `Face ID check failed: ${stale}`;
  try {
    const message = new TextEncoder().encode(deviceActionMessage({ ...action, ts: Number(proof.ts) }));
    const ok = verify(null, message, toKeyObject(key.publicKey), new Uint8Array(Buffer.from(proof.signature, "base64")));
    return ok ? null : "Face ID check failed: bad signature";
  } catch {
    return "Face ID check failed: bad signature";
  }
}
