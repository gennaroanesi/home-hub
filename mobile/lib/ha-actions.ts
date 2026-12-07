// Home Assistant devices from the phone (the Home devices screen and the
// house map), through Home Hub like the web: live states from
// /api/devices/states, actions through /api/devices/control. The phone
// holds no Home Assistant token.
//
// A HIGH-sensitivity device (locks, the garage) needs Face ID: this phone's
// Face ID key signs the action (lib/device-key.ts). Without a key the
// person can set one up (one Duo approval) or approve this one action with
// a Duo push, like the web.

import { Alert } from "react-native";
import { getCurrentUser } from "aws-amplify/auth";

import { authedFetch } from "./authed-fetch";
import { WEB_BASE_URL } from "./web-api";
import { deviceKeyId, forgetDeviceKey, setUpDeviceKey, signDeviceAction, type FaceIdProof } from "./device-key";

type Controllable = { entityId: string; domain?: string | null; sensitivity?: string | null; friendlyName?: string | null };

export interface HaEntityState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
}

/** Live state of every household device, and Home Assistant's public address. */
export async function fetchDeviceStates(): Promise<{ states: HaEntityState[]; haUrl: string }> {
  const res = await authedFetch(`${WEB_BASE_URL}/api/devices/states`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return { states: data.states ?? [], haUrl: data.haUrl ?? "" };
}

type Sent = { ok: true } | { ok: false; error: string; faceIdRejected?: boolean };

async function send(entityId: string, service: string, faceId?: FaceIdProof): Promise<Sent> {
  const res = await authedFetch(`${WEB_BASE_URL}/api/devices/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entityId, service, ...(faceId ? { faceId } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  return res.ok ? { ok: true } : { ok: false, error: data?.error ?? `HTTP ${res.status}`, faceIdRejected: !!data?.faceIdRejected };
}

const label = (d: Controllable, service: string) => `${service.replace(/_/g, " ")} ${d.friendlyName ?? d.entityId}`;

function ask(title: string, message: string, buttons: { text: string; value: string; style?: "cancel" | "destructive" | "default" }[]): Promise<string | null> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      buttons.map((b) => ({ text: b.text, style: b.style, onPress: () => resolve(b.value) })),
      { cancelable: true, onDismiss: () => resolve(null) },
    );
  });
}

/** Face ID, or (no key) set one up / Duo for this once. The proof, "duo", or null when cancelled. */
async function approveHigh(d: Controllable, service: string): Promise<FaceIdProof | "duo" | null> {
  const { username } = await getCurrentUser();
  const action = { username, entityId: d.entityId, service, serviceData: {} };
  if (await deviceKeyId()) {
    const proof = await signDeviceAction(action, `${label(d, service)}`);
    if (proof) return proof;
    const pick = await ask("Face ID didn't go through", `Approve "${label(d, service)}" with a Duo push instead?`, [
      { text: "Cancel", value: "cancel", style: "cancel" },
      { text: "Send Duo push", value: "duo" },
    ]);
    return pick === "duo" ? "duo" : null;
  }
  const pick = await ask(
    "Use Face ID for locks and the garage?",
    "Set it up once on this phone (one Duo approval) and these actions only need Face ID from then on. Or approve just this one with a Duo push.",
    [
      { text: "Cancel", value: "cancel", style: "cancel" },
      { text: "Duo this time", value: "duo" },
      { text: "Set up Face ID", value: "setup" },
    ],
  );
  if (pick === "duo") return "duo";
  if (pick !== "setup") return null;
  try {
    await setUpDeviceKey();
  } catch (err: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    Alert.alert("Face ID not set up", err?.message ?? String(err));
    return null;
  }
  return signDeviceAction(action, `${label(d, service)}`);
}

/** Runs it; true when Home Assistant accepted it, false when refused, cancelled or failed (already told). */
export async function runHaAction(d: Controllable, service: string): Promise<boolean> {
  try {
    let result: Sent;
    if (d.sensitivity === "HIGH") {
      const approval = await approveHigh(d, service);
      if (!approval) return false;
      result = await send(d.entityId, service, approval === "duo" ? undefined : approval);
      if (!result.ok && result.faceIdRejected) {
        // The server no longer knows this phone's key: drop it so the next try offers set-up again.
        await forgetDeviceKey();
      }
    } else {
      result = await send(d.entityId, service);
    }
    if (!result.ok) {
      Alert.alert("Action failed", result.error);
      return false;
    }
    return true;
  } catch (err: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    Alert.alert("Action failed", err?.message ?? String(err));
    return false;
  }
}
