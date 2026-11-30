"use client";

// Show / hide money amounts (the eye button): one setting per device, kept
// in localStorage, that every <Money> follows (components/finance/ui.tsx),
// so the home page's money card and the finance pages can be shown
// without the numbers. It also switches fmtCurrency's mask (lib/finance/dates.ts),
// and the finance frame redraws its content when it flips, so amounts
// formatted outside <Money> follow too.

import React, { useSyncExternalStore } from "react";
import { Button } from "@heroui/button";
import { Tooltip } from "@heroui/react";
import { FaEye, FaEyeSlash } from "react-icons/fa";

import { setAmountMask } from "@/lib/finance/dates";

const KEY = "hh:hide-amounts";
const EVENT = "hh:hide-amounts";
export const HIDDEN_AMOUNT = "•••••";

function read(): boolean {
  // Hidden unless this device chose to show them.
  let hidden = true;
  try {
    hidden = window.localStorage.getItem(KEY) !== "0";
  } catch {
    // Storage blocked: amounts stay hidden.
  }
  setAmountMask(hidden); // every fmtCurrency follows it
  return hidden;
}

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange); // another tab
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function setHideAmounts(hidden: boolean) {
  try {
    window.localStorage.setItem(KEY, hidden ? "1" : "0");
  } catch {
    // Storage blocked: the change still applies until the page reloads.
  }
  window.dispatchEvent(new Event(EVENT));
}

/** Whether amounts are hidden on this device: hidden until shown with the eye button (and while rendering on the server). */
export function useHideAmounts(): boolean {
  return useSyncExternalStore(subscribe, read, () => true);
}

export function HideAmountsButton({ size = "sm" }: { size?: "sm" | "md" }) {
  const hidden = useHideAmounts();
  const label = hidden ? "Show amounts" : "Hide amounts";
  return (
    <Tooltip content={label} delay={400}>
      <Button isIconOnly size={size} variant="light" aria-label={label} aria-pressed={hidden} onPress={() => setHideAmounts(!hidden)}>
        {hidden ? <FaEyeSlash className="text-default-500" /> : <FaEye className="text-default-500" />}
      </Button>
    </Tooltip>
  );
}
