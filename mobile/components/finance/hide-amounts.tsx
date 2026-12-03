// Show / hide money amounts on the phone (the eye in every finance header),
// like the web's eye button (components/finance/hide-amounts.tsx): one
// setting per device, kept in AsyncStorage, that switches fmtCurrency's mask
// (lib/finance/dates.ts). Every finance screen calls useHideAmounts() so it
// redraws when the eye flips. The phone shows amounts until it's tapped.

import { useSyncExternalStore } from "react";
import { Pressable } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { setAmountMask } from "../../../lib/finance/dates";

const KEY = "hh:hide-amounts";
let hidden = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  hidden = next;
  setAmountMask(next);
  for (const l of listeners) l();
}

// Load the saved choice once.
AsyncStorage.getItem(KEY)
  .then((v) => v === "1" && set(true))
  .catch(() => undefined);

export function setHideAmounts(next: boolean) {
  set(next);
  AsyncStorage.setItem(KEY, next ? "1" : "0").catch(() => undefined);
}

/** Whether amounts are hidden; the screen redraws when it changes. */
export function useHideAmounts(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => hidden,
  );
}

export function HideAmountsButton({ color }: { color: string }) {
  const h = useHideAmounts();
  return (
    <Pressable onPress={() => setHideAmounts(!h)} hitSlop={10} accessibilityLabel={h ? "Show amounts" : "Hide amounts"} style={{ paddingHorizontal: 6 }}>
      <Ionicons name={h ? "eye-off-outline" : "eye-outline"} size={22} color={color} />
    </Pressable>
  );
}
