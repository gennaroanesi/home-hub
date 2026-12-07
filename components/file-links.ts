// Signed /api/d links (lib/file-link.ts) for attachments on the web, from
// GET /api/files/link (session cookie). The image CDN (originalPhotoUrl)
// only serves images: a PDF / video / audio through it fails, and the
// bucket refuses bare links from outside the home network. Images keep
// their CDN thumbnails; opening, downloading and playing files use these.

import { useEffect, useState } from "react";

import { fileLinkQueries, isAppLinkableKey } from "@/lib/file-link-keys";

export interface FileLinks {
  links: Record<string, string>;
  /** Epoch ms. */
  expiresAt: number;
}

export async function fetchFileLinks(keys: string[]): Promise<FileLinks> {
  const wanted = [...new Set(keys.filter(isAppLinkableKey))];
  const out: FileLinks = { links: {}, expiresAt: Number.MAX_SAFE_INTEGER };
  // Several short requests rather than one long URL: the firewall refuses
  // a query string over 2 KB (fileLinkQueries).
  for (const qs of fileLinkQueries(wanted)) {
    const res = await fetch(`/api/files/link?${qs}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.links) throw new Error(body.error ?? `Couldn't get a link to the file (${res.status})`);
    Object.assign(out.links, body.links);
    out.expiresAt = Math.min(out.expiresAt, body.expiresAt ?? Date.now() + 10 * 60_000);
  }
  return out;
}

/** Links for a short list of files (one record's attachments), renewed before they expire. */
export function useFileLinks(keys: string[]): Record<string, string> {
  const [links, setLinks] = useState<Record<string, string>>({});
  const joined = [...new Set(keys)].sort().join("\n");
  useEffect(() => {
    const list = joined ? joined.split("\n") : [];
    if (!list.some(isAppLinkableKey)) {
      setLinks({});
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const load = async () => {
      try {
        const f = await fetchFileLinks(list);
        if (stopped) return;
        setLinks(f.links);
        timer = setTimeout(load, Math.max(30_000, f.expiresAt - Date.now() - 60_000));
      } catch {
        if (!stopped) timer = setTimeout(load, 60_000);
      }
    };
    void load();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [joined]);
  return links;
}

/**
 * Opens a file in a new tab through a fresh signed link. The tab is opened
 * before the request so the browser doesn't treat it as a popup.
 */
export async function openFile(key: string, fallbackUrl?: string): Promise<void> {
  const tab = window.open("", "_blank");
  try {
    const url = isAppLinkableKey(key) ? (await fetchFileLinks([key])).links[key] : fallbackUrl;
    if (!url) throw new Error("This file can't be opened from here");
    if (tab) tab.location.href = url;
    else window.location.href = url;
  } catch (err) {
    tab?.close();
    alert(`Couldn't open the file: ${err instanceof Error ? err.message : String(err)}`);
  }
}
