"use client";

// A page note (lib/note-page.ts) shown live: the page runs in a sandboxed
// iframe (scripts only: no same-origin, so it can't touch the app, the login
// or any data). Its localStorage / hh.save() come back here as messages and
// are saved on the note (homeNote.pageState), debounced; the frame reports
// its height so it fits its content.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { generateClient } from "aws-amplify/data";
import { addToast } from "@heroui/react";

import type { Schema } from "@/amplify/data/resource";
import { heightFromMessage, pageDocument, parsePageState, stateFromMessage } from "@/lib/note-page";

// Signed in as the user (the default mode is IAM, which this model's update refused).
const client = generateClient<Schema>({ authMode: "userPool" });

export function NotePageFrame({
  noteId,
  html,
  pageState,
  minHeight = 240,
  maxHeight,
  className,
}: {
  noteId: string;
  html: string;
  /** homeNote.pageState as stored. Read once per page load: the frame keeps the live copy. */
  pageState: unknown;
  minHeight?: number;
  /** Cap (a preview in a list); the page scrolls inside past it. */
  maxHeight?: number;
  className?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(minHeight);
  // Built from the state as loaded; later saves don't rebuild (and reload) the frame.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const doc = useMemo(() => pageDocument(html, parsePageState(pageState), "web"), [html, noteId]);
  const pending = useRef<Record<string, unknown> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const save = async () => {
      timer.current = null;
      const state = pending.current;
      pending.current = null;
      if (!state) return;
      const r = await client.models.homeNote.update({ id: noteId, pageState: JSON.stringify(state) }).catch((e) => ({ errors: [{ message: String(e) }] }));
      if ("errors" in r && r.errors?.length) addToast({ title: "Couldn't save the page's state", description: r.errors[0].message, color: "warning" });
    };
    const onMessage = (e: MessageEvent) => {
      // Only this note's frame.
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const h = heightFromMessage(e.data);
      if (h != null) return setHeight(Math.max(minHeight, h));
      const state = stateFromMessage(e.data);
      if (!state) return;
      pending.current = state;
      if (!timer.current) timer.current = setTimeout(() => void save(), 800);
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      if (timer.current) {
        clearTimeout(timer.current);
        void save();
      }
    };
  }, [noteId, minHeight]);

  const shown = maxHeight ? Math.min(height, maxHeight) : height;
  return (
    <iframe
      ref={frame}
      title="Note page"
      srcDoc={doc}
      // Scripts, forms, dialogs and links in a new tab; never same-origin.
      sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox"
      className={`w-full rounded-lg border border-default-200 bg-white ${className ?? ""}`}
      style={{ height: shown }}
    />
  );
}
