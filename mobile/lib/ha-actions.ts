// Running a Home Assistant service from the phone (the Home screen and the
// house map): straight to HA (lib/ha.ts). A HIGH-sensitivity device (locks,
// the garage) only on the home WiFi and after a confirm; away from home the
// phone refuses and points to Janet, whose path asks for Duo.

import { Alert } from "react-native";

import { callService, type ActiveHaConfig } from "./ha";

type Controllable = { entityId: string; domain?: string | null; sensitivity?: string | null; friendlyName?: string | null };

/** Runs it; true when HA accepted it, false when refused, cancelled or failed (already told). */
export async function runHaAction(cfg: ActiveHaConfig, d: Controllable, service: string): Promise<boolean> {
  if (d.sensitivity === "HIGH") {
    if (!cfg.isLocal) {
      Alert.alert(
        "HIGH-sensitivity device",
        "Connect to your home WiFi to control this from mobile, or ask Janet from anywhere — HIGH-sensitivity actions skip Duo only when the app is on the home network.",
      );
      return false;
    }
    const confirmed = await new Promise<boolean>((resolve) => {
      Alert.alert(
        `${service} ${d.friendlyName ?? d.entityId}?`,
        "Confirm — this is a HIGH-sensitivity device.",
        [
          { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
          { text: service, style: "destructive", onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      );
    });
    if (!confirmed) return false;
  }
  try {
    await callService(cfg, d.domain ?? "homeassistant", service, { entity_id: d.entityId });
    return true;
  } catch (err: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    Alert.alert("Action failed", err?.message ?? String(err));
    return false;
  }
}
