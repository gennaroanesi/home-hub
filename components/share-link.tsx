"use client";

// "Share link" for one thing in the app (a transaction, an item, a document…):
// a URL that opens the same page with that thing's detail open
// (/finance/transactions?tx=…). On a phone / iPad it opens the share sheet
// (Messages, WhatsApp…); elsewhere it copies the link. The link needs a
// login to open: whoever gets it signs in and lands on it (login keeps
// ?next=).

import React from "react";
import { Button } from "@heroui/button";
import { Tooltip } from "@heroui/react";
import { addToast } from "@heroui/react";
import { FaLink } from "react-icons/fa";

/** Absolute URL for an in-app path ("/inventory?item=abc"). */
export function appUrl(path: string): string {
  if (typeof window === "undefined") return path;
  return new URL(path, window.location.origin).toString();
}

/** Share sheet where there is one (touch devices), else copy. Resolves to what happened. */
export async function shareLink(path: string, title?: string): Promise<"shared" | "copied" | "failed"> {
  const url = appUrl(path);
  const touch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
  if (touch && typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ url, title });
      return "shared";
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return "failed";
      // Fall through to copying.
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    addToast({ title: "Link copied", description: title, color: "success" });
    return "copied";
  } catch {
    // Clipboard blocked (http, old browser): show the link to copy by hand.
    window.prompt("Copy this link", url);
    return "copied";
  }
}

/** A small link icon button: shares / copies the link to `path`. */
export function ShareLinkButton({ path, title, label = "Share link", className }: { path: string; title?: string; label?: string; className?: string }) {
  return (
    <Tooltip content={label} delay={400}>
      <Button isIconOnly size="sm" variant="light" aria-label={label} className={className} onPress={() => void shareLink(path, title)}>
        <FaLink className="text-default-500" />
      </Button>
    </Tooltip>
  );
}
