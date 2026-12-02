"use client";

// The shared "Notes" field for any object's `notes` text (a budget line, a
// contact, an account…): markdown, edited in a plain box with a hint and a
// Preview toggle, shown with <NotesText>. Longer, standalone or several notes
// on one thing are homeNote records instead (NotesSection). Notes already
// written open formatted (Preview); clicking them switches to editing.

import React, { useEffect, useRef, useState } from "react";
import { Textarea } from "@heroui/input";
import { Button } from "@heroui/button";

import { Markdown } from "@/components/markdown";

export const NOTES_HINT = "Markdown: **bold**, - lists, - [ ] to-dos, [links](https://…)";

export function NotesField({
  value,
  onChange,
  label = "Notes",
  placeholder,
  minRows = 2,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  placeholder?: string;
  minRows?: number;
  className?: string;
}) {
  // Notes already written open formatted; click them (or Edit) to change them.
  const [preview, setPreviewState] = useState(() => !!value.trim());
  // Forms often fill their values just after opening: follow them until the
  // person types or switches mode themselves.
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current) setPreviewState(!!value.trim());
  }, [value]);
  const setPreview = (v: boolean) => {
    touched.current = true;
    setPreviewState(v);
  };
  const change = (v: string) => {
    touched.current = true;
    onChange(v);
  };
  return (
    <div className={`flex flex-col gap-1 ${className ?? ""}`}>
      {preview ? (
        <div
          role="button"
          tabIndex={0}
          title="Click to edit"
          className="rounded-medium bg-default-100 px-3 py-2 min-h-16 cursor-text hover:bg-default-200 transition-colors"
          onClick={(e) => {
            // Links inside the notes still open; anywhere else switches to editing.
            if ((e.target as HTMLElement).closest("a")) return;
            setPreview(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") setPreview(false);
          }}
        >
          <div className="text-xs text-default-500 mb-1">{label}</div>
          {value.trim() ? <NotesText content={value} /> : <span className="text-sm text-default-400">Nothing yet</span>}
        </div>
      ) : (
        <Textarea label={label} value={value} onValueChange={change} autoFocus={touched.current} minRows={minRows} maxRows={12} placeholder={placeholder} description={NOTES_HINT} />
      )}
      {value.trim() && (
        <Button size="sm" variant="light" className="self-end -mt-1 h-6 min-w-0 px-2 text-xs" onPress={() => setPreview(!preview)}>
          {preview ? "Edit" : "Preview"}
        </Button>
      )}
    </div>
  );
}

/** A `notes` field shown as markdown, compact (no big margins); nothing when empty. */
export function NotesText({ content, className, clamp }: { content: string | null | undefined; className?: string; clamp?: boolean }) {
  if (!content?.trim()) return null;
  return <Markdown content={content} className={`text-sm text-default-600 [&_p]:my-0.5 [&_ul]:my-0.5 [&_ol]:my-0.5 [&_li]:my-0 ${clamp ? "line-clamp-3" : ""} ${className ?? ""}`} />;
}
