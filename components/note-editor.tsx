"use client";

// The note editor itself: title, whose, markdown body, Save / Cancel. Used
// in place on /notes (the card turns into this) and inside NoteModal (task,
// event, trip, visit and provider notes). Saves through the save_note op.
// The markdown editor touches `window` on import, so it loads client-only.

import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { generateClient } from "aws-amplify/data";
import { Button } from "@heroui/button";
import { Input } from "@heroui/input";
import { addToast } from "@heroui/react";

import { PeoplePicker } from "@/components/people-picker";
import { householdMembers } from "@/lib/household";
import { listAllPages } from "@/lib/list-all";
import { noteOwnerIds } from "@/lib/note-owners";
import { callOp } from "@/lib/ops-client";
import type { Schema } from "@/amplify/data/resource";

const client = generateClient<Schema>({ authMode: "userPool" });

type Note = Schema["homeNote"]["type"];
type Person = Schema["homePerson"]["type"];
export type NoteParentType = "TASK" | "EVENT" | "TRIP" | "VISIT" | "PROVIDER";

const MDEditor = dynamic(() => import("@uiw/react-md-editor"), {
  ssr: false,
  loading: () => <div className="h-40 bg-default-100 rounded-md animate-pulse" />,
});

// Household members, loaded once per page.
let peopleCache: Promise<Person[]> | null = null;
function loadPeople(): Promise<Person[]> {
  peopleCache ??= listAllPages<Person>(client.models.homePerson, { limit: 1000 })
    .then((all) => householdMembers(all).sort((a, b) => a.name.localeCompare(b.name)))
    .catch((e) => {
      peopleCache = null;
      throw e;
    });
  return peopleCache;
}

export interface NoteEditorProps {
  /** Existing note to edit; null/undefined creates one. */
  editing?: Note | null;
  /** Where a new note is attached (both or neither). */
  parentType?: NoteParentType;
  parentId?: string;
  /** Height of the markdown editor. */
  height?: number;
  autoFocus?: boolean;
  onSaved?: (noteId: string) => void;
  onCancel: () => void;
}

export function NoteEditor({ editing, parentType, parentId, height = 360, autoFocus, onSaved, onCancel }: NoteEditorProps) {
  const [title, setTitle] = useState(editing?.title ?? "");
  const [content, setContent] = useState(editing?.content ?? "");
  const [ownerIds, setOwnerIds] = useState<string[]>(editing ? noteOwnerIds(editing) : []);
  const [people, setPeople] = useState<Person[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    loadPeople().then(setPeople).catch(() => {});
  }, []);

  async function save() {
    if (!content.trim()) {
      addToast({ title: "Note can't be empty", color: "warning" });
      return;
    }
    setSaving(true);
    try {
      const r = editing
        ? await callOp(client, "save_note", { noteId: editing.id, title, content, ownerPersonIds: ownerIds })
        : await callOp(client, "save_note", {
            title,
            content,
            ownerPersonIds: ownerIds,
            // Standalone notes are allowed; the op checks the parent pair.
            ...(parentType ? { parentType } : {}),
            ...(parentId ? { parentId } : {}),
          });
      if ("error" in r) throw new Error(r.error);
      addToast({ title: editing ? "Note updated" : "Note saved", color: "success" });
      onSaved?.(r.result.note.id);
    } catch (err) {
      addToast({ title: "Save failed", description: err instanceof Error ? err.message : String(err), color: "danger" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="flex flex-col gap-3"
      onKeyDown={(e) => {
        // ⌘/Ctrl+Enter saves, Escape cancels.
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void save();
        } else if (e.key === "Escape") onCancel();
      }}
    >
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_16rem] gap-3">
        <Input label="Title (optional)" placeholder="WiFi password, packing list, …" value={title} onValueChange={setTitle} autoFocus={autoFocus} />
        <PeoplePicker label="Whose" people={people} selectedIds={ownerIds} onChange={setOwnerIds} placeholder="Household" />
      </div>
      <div data-color-mode="light">
        <MDEditor value={content} onChange={(v) => setContent(v ?? "")} height={height} preview="edit" />
      </div>
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-xs text-default-400 hidden sm:inline">⌘↵ to save · Esc to cancel</span>
        <Button variant="light" onPress={onCancel} isDisabled={saving}>
          Cancel
        </Button>
        <Button color="primary" onPress={() => void save()} isLoading={saving}>
          {editing ? "Save" : "Create"}
        </Button>
      </div>
    </div>
  );
}
