import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
// The phone signs with @noble/curves (mobile/lib/device-key.ts); check its
// signatures verify with node's crypto on the server.
import { ed25519 } from "../mobile/node_modules/@noble/curves/ed25519.js";

import { deviceActionMessage, staleReason, toBase64 } from "./device-action-auth";
import { checkFaceIdProof, publicKeyProblem, type DeviceKey } from "./device-keys-server";

const now = 1_765_000_000_000;
const action = { username: "gennaro", entityId: "lock.front_door", service: "unlock", serviceData: {} };

function phoneKey(username = "gennaro") {
  const priv = ed25519.utils.randomPrivateKey();
  const key: DeviceKey = { id: "k1", username, publicKey: toBase64(ed25519.getPublicKey(priv)), name: "iPhone", createdAt: "" };
  const signAt = (a: typeof action, ts: number) => toBase64(ed25519.sign(new TextEncoder().encode(deviceActionMessage({ ...a, ts })), priv));
  return { key, signAt };
}

describe("Face ID proofs for HIGH devices", () => {
  it("accept the phone's signature for exactly this action", () => {
    const { key, signAt } = phoneKey();
    const proof = { keyId: "k1", ts: now - 5_000, signature: signAt(action, now - 5_000) };
    expect(checkFaceIdProof(action, proof, [key], now)).toBeNull();
    // Another device, another service, or someone else's key: no.
    expect(checkFaceIdProof({ ...action, entityId: "cover.garage" }, proof, [key], now)).toMatch(/bad signature/);
    expect(checkFaceIdProof({ ...action, service: "lock" }, proof, [key], now)).toMatch(/bad signature/);
    expect(checkFaceIdProof({ ...action, username: "cristine" }, proof, [key], now)).toMatch(/isn't registered/);
    expect(checkFaceIdProof(action, { ...proof, keyId: "nope" }, [key], now)).toMatch(/isn't registered/);
  });

  it("expire after a minute and refuse the future", () => {
    const { key, signAt } = phoneKey();
    const old = now - 61_000;
    expect(checkFaceIdProof(action, { keyId: "k1", ts: old, signature: signAt(action, old) }, [key], now)).toMatch(/expired/);
    expect(staleReason(now + 60_000, now)).toMatch(/future/);
  });

  it("sign the same message whatever order serviceData's keys come in", () => {
    const a = deviceActionMessage({ ...action, serviceData: { b: 1, a: { d: 2, c: 3 } }, ts: 1 });
    const b = deviceActionMessage({ ...action, serviceData: { a: { c: 3, d: 2 }, b: 1 }, ts: 1 });
    expect(a).toBe(b);
  });

  it("only take real Ed25519 public keys, and verify node-made signatures too", () => {
    expect(publicKeyProblem("abc")).toMatch(/32-byte/);
    expect(publicKeyProblem(undefined)).toMatch(/required/);
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64");
    expect(publicKeyProblem(raw)).toBeNull();
    const sig = sign(null, new TextEncoder().encode(deviceActionMessage({ ...action, ts: now })), privateKey).toString("base64");
    expect(checkFaceIdProof(action, { keyId: "n", ts: now, signature: sig }, [{ id: "n", username: "gennaro", publicKey: raw, name: "", createdAt: "" }], now)).toBeNull();
  });
});
