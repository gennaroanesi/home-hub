"use client";

// "Where you are" on a page lives in the URL query, not only in React state,
// so a refresh lands you back in the same place and a link can be shared
// (open tab, category drilled into, the transaction whose detail is open…).
//
//   const [tab, setTab] = useUrlState("tab", "items");     // ?tab=rooms
//   const [txId, setTxId] = useUrlState("tx");             // ?tx=abc123
//   setTab("rooms", { push: true })   // a new history entry: Back returns
//   setTxId(null)                     // drops the key from the URL
//
// The default value is never written (a clean URL means "the default").
// Several setters called in the same tick are merged into one navigation,
// so they don't overwrite each other. Navigation is shallow: no data refetch.

import { useCallback, useEffect, useRef, useState } from "react";
import Router, { useRouter } from "next/router";

type Patch = Record<string, string | null>;
let pending: Patch | null = null;
let pendingPush = false;

function flush() {
  const patch = pending;
  const push = pendingPush;
  pending = null;
  pendingPush = false;
  if (!patch || typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  for (const [k, v] of Object.entries(patch)) {
    if (v == null || v === "") params.delete(k);
    else params.set(k, v);
  }
  const qs = params.toString();
  const url = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
  if (url === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  void (push ? Router.push : Router.replace)(url, undefined, { shallow: true, scroll: false });
}

/** Change several query keys at once (null / "" removes one). */
export function setUrlQuery(patch: Patch, opts?: { push?: boolean }) {
  pending = { ...(pending ?? {}), ...patch };
  pendingPush ||= !!opts?.push;
  queueMicrotask(flush);
}

/** One query key as state. Until the router is ready (first render after a refresh) it reads `fallback`. */
export function useUrlState(key: string, fallback = ""): [string, (value: string | null, opts?: { push?: boolean }) => void] {
  const router = useRouter();
  const raw = router.query[key];
  const urlValue = (Array.isArray(raw) ? raw[0] : raw) ?? fallback;
  // The URL catches up asynchronously; until it does, show what was set, so
  // a search box typed into quickly doesn't drop letters.
  const [local, setLocal] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (local !== undefined && urlValue === local) setLocal(undefined);
  }, [urlValue, local]);
  const set = useCallback(
    (v: string | null, opts?: { push?: boolean }) => {
      setLocal(v ?? fallback);
      setUrlQuery({ [key]: v == null || v === fallback ? null : v }, opts);
    },
    [key, fallback],
  );
  return [local ?? urlValue, set];
}

/** A list in one query key, comma-separated (?accounts=a,b). */
export function useUrlList(key: string): [string[], (value: string[], opts?: { push?: boolean }) => void] {
  const [raw, setRaw] = useUrlState(key);
  const list = raw ? raw.split(",").filter(Boolean) : [];
  const set = useCallback((v: string[], opts?: { push?: boolean }) => setRaw(v.length ? v.join(",") : null, opts), [setRaw]);
  return [list, set];
}

/** True once the query string has been read (use it to wait before opening something by id from the URL). */
export function useUrlReady(): boolean {
  return useRouter().isReady;
}

/**
 * The row whose detail is open, by id in the URL (?key=…). Once `ready`
 * (the list is loaded), the id from the URL is opened with `open` (once:
 * a refresh or a shared link); an id that isn't there is dropped. Call the
 * returned setter with the id when opening, null when closing.
 */
export function useUrlDetail<T extends { id: string }>(key: string, rows: T[], ready: boolean, open: (row: T) => void): (id: string | null) => void {
  const [param, setParam] = useUrlState(key);
  const urlReady = useRouter().isReady;
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !ready || !urlReady) return;
    done.current = true;
    if (!param) return;
    const row = rows.find((r) => r.id === param);
    if (row) open(row);
    else setParam(null);
  }, [ready, urlReady, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  return setParam;
}
