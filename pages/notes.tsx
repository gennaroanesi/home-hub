"use client";

// Standalone /notes page. Lists every homeNote across the household,
// most-recently-edited first, with a parent-type filter. Click a note
// to edit; click the parent badge to jump to the parent record. Mirrors
// /attachments and /reminders in look/structure. The person filter shows
// that person's notes plus household ones (lib/note-owners.ts), like /tasks.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/router";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { Button } from "@heroui/button";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { Chip } from "@heroui/chip";
import { Input } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import {
  FaArrowLeft,
  FaPen,
  FaPlus,
  FaSearch,
  FaStickyNote,
  FaTrash,
} from "react-icons/fa";

import DefaultLayout from "@/layouts/default";
import { NoteEditor, type NoteParentType } from "@/components/note-editor";
import { NotePageFrame } from "@/components/note-page-frame";
import { isPageNote } from "@/lib/note-page";
import type { Schema } from "@/amplify/data/resource";
import { callOp } from "@/lib/ops-client";
import { householdMembers } from "@/lib/household";
import { listAllPages } from "@/lib/list-all";
import { noteOwnerIds, noteOwnerLabel, noteVisibleTo } from "@/lib/note-owners";
import { searchNotes } from "@/lib/note-search";
import { loginHref } from "@/lib/login-redirect";
import { useUrlState } from "@/components/use-url-state";

const client = generateClient<Schema>({ authMode: "userPool" });

type Note = Schema["homeNote"]["type"];
type Person = Schema["homePerson"]["type"];

const Markdown = dynamic(() => import("@uiw/react-markdown-preview"), {
  ssr: false,
  loading: () => null,
});

// Parent-type filter labels + colors. Mirrors the linked-parent chip on
// /reminders so users see consistent badges across pages.
const PARENT_LABELS: Record<NoteParentType, string> = {
  TASK: "Task",
  EVENT: "Event",
  TRIP: "Trip",
  VISIT: "Visit",
  PROVIDER: "Provider",
};
const PARENT_COLORS: Record<NoteParentType, "primary" | "secondary" | "warning" | "success" | "default"> = {
  TASK: "primary",
  EVENT: "secondary",
  TRIP: "warning",
  VISIT: "success",
  PROVIDER: "default",
};

interface ParentLookup {
  // parentId → human label (task title, event title, trip name)
  task: Map<string, string>;
  event: Map<string, string>;
  trip: Map<string, string>;
  visit: Map<string, string>;
  provider: Map<string, string>;
}

export default function NotesPage() {
  const router = useRouter();
  const [notes, setNotes] = useState<Note[]>([]);
  const [parents, setParents] = useState<ParentLookup>({
    task: new Map(),
    event: new Map(),
    trip: new Map(),
    visit: new Map(),
    provider: new Map(),
  });
  const [loading, setLoading] = useState(true);
  // Filters live in the URL (?show ?q ?person): a refresh keeps them.
  const [filterRaw, setFilterRaw] = useUrlState("show", "ALL");
  const filter = filterRaw as "ALL" | NoteParentType | "STANDALONE";
  const setFilter = (v: "ALL" | NoteParentType | "STANDALONE") => setFilterRaw(v);
  const [search, setSearch] = useUrlState("q");
  // ?note=<id>: just that note (a link from the phone, or shared).
  const [onlyNote, setOnlyNote] = useUrlState("note");
  const [people, setPeople] = useState<Person[]>([]);
  const [personFilter, setPersonFilter] = useUrlState("person", "all");
  // The note being edited in place ("new" = the blank one at the top).
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        await getCurrentUser();
        await loadAll();
      } catch {
        router.push(loginHref());
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    // Pull notes + the three parent collections in parallel so we can
    // resolve parent labels without N round-trips.
    const [allNotes, tasksRes, eventsRes, tripsRes, visitsRes, providersRes, persons] = await Promise.all([
      // Every page, so search covers every note.
      listAllPages<Note>(client.models.homeNote, { limit: 1000 }),
      client.models.homeTask.list(),
      client.models.homeCalendarEvent.list(),
      client.models.homeTrip.list(),
      client.models.homeMedicalVisit.list({ limit: 500 }),
      client.models.homeHealthProvider.list({ limit: 500 }),
      listAllPages<Person>(client.models.homePerson, { limit: 1000 }),
    ]);
    setPeople(householdMembers(persons).sort((a, b) => a.name.localeCompare(b.name)));
    const sorted = [...allNotes].sort(
      (a, b) =>
        new Date(b.updatedAt ?? b.createdAt).getTime() -
        new Date(a.updatedAt ?? a.createdAt).getTime()
    );
    setNotes(sorted);
    setParents({
      task: new Map((tasksRes.data ?? []).map((t) => [t.id, t.title])),
      event: new Map((eventsRes.data ?? []).map((e) => [e.id, e.title])),
      trip: new Map((tripsRes.data ?? []).map((t) => [t.id, t.name])),
      visit: new Map(
        (visitsRes.data ?? []).map((v) => [
          v.id,
          `${v.title ?? "Visit"} (${new Date(v.visitAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })})`,
        ]),
      ),
      provider: new Map((providersRes.data ?? []).map((p) => [p.id, p.name])),
    });
    setLoading(false);
  }, []);

  const filtered = useMemo(() => {
    if (onlyNote) return notes.filter((n) => n.id === onlyNote);
    let result = notes.filter((n) => noteVisibleTo(n, personFilter));
    if (filter === "STANDALONE") {
      result = result.filter((n) => !n.parentType || !n.parentId);
    } else if (filter !== "ALL") {
      result = result.filter((n) => n.parentType === filter);
    }
    // Every word must appear in the title, content or parent's name; title
    // hits first (lib/note-search.ts, same as list_notes).
    return searchNotes(result, search, (n) => (n.parentType && n.parentId ? parentLabel(n) : ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, filter, search, parents, personFilter, onlyNote]);

  function parentLabel(n: Note): string {
    if (!n.parentType || !n.parentId) return "—";
    const map = parents[n.parentType.toLowerCase() as keyof ParentLookup];
    return map?.get(n.parentId) ?? "(unknown)";
  }

  async function handleDelete(n: Note) {
    if (!confirm("Delete this artifact?")) return;
    const r = await callOp(client, "delete_note", { noteId: n.id });
    if ("error" in r) return void alert(r.error);
    setNotes((prev) => prev.filter((x) => x.id !== n.id));
  }

  function openEdit(n: Note) {
    setEditingId(n.id);
  }

  function openCreate() {
    setEditingId("new");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  return (
    <DefaultLayout>
      {/* One note per row: notes are often long (tables, lists), so they get the width. */}
      <div className="max-w-5xl mx-auto px-4 py-6">
        <div className="flex items-center justify-between mb-4 gap-2">
          <div className="flex items-center gap-3">
            <Button size="sm" isIconOnly variant="light" onPress={() => router.push("/")}>
              <FaArrowLeft />
            </Button>
            <div>
              <h1 className="text-2xl font-bold flex items-center gap-2">
                <FaStickyNote className="text-default-500" />
                Artifacts
              </h1>
              <p className="text-xs text-default-500">
                {filtered.length} of {notes.length} notes
              </p>
            </div>
          </div>
          <Button
            size="sm"
            color="primary"
            startContent={<FaPlus size={10} />}
            onPress={openCreate}
          >
            New artifact
          </Button>
        </div>

        <div className="flex gap-2 mb-4 flex-wrap">
          <Input
            size="sm"
            placeholder="Search by title, content, or parent…"
            value={search}
            onValueChange={setSearch}
            startContent={<FaSearch size={12} className="text-default-400" />}
            className="flex-1 min-w-[200px]"
            isClearable
            onClear={() => setSearch("")}
          />
          <Select
            label="Person"
            size="sm"
            selectedKeys={[personFilter]}
            onChange={(e) => setPersonFilter(e.target.value || "all")}
            className="max-w-[150px]"
          >
            <>
              <SelectItem key="all" textValue="All">All</SelectItem>
              {people.map((p) => (
                <SelectItem key={p.id} textValue={p.name}>{p.name}</SelectItem>
              )) as any}
            </>
          </Select>
          <Select
            label="Filter"
            size="sm"
            selectedKeys={[filter]}
            onChange={(e) =>
              setFilter(
                (e.target.value || "ALL") as "ALL" | NoteParentType | "STANDALONE"
              )
            }
            className="max-w-[160px]"
          >
            <SelectItem key="ALL">All</SelectItem>
            <SelectItem key="STANDALONE">Standalone</SelectItem>
            <SelectItem key="TASK">Tasks</SelectItem>
            <SelectItem key="EVENT">Events</SelectItem>
            <SelectItem key="TRIP">Trips</SelectItem>
            <SelectItem key="VISIT">Visits</SelectItem>
            <SelectItem key="PROVIDER">Providers</SelectItem>
          </Select>
        </div>

        {loading && <p className="text-center text-default-400 py-6">Loading…</p>}

        {!loading && filtered.length === 0 && (
          <Card>
            <CardBody className="text-center py-10 text-default-500">
              <p className="text-sm">
                {notes.length === 0 ? "No artifacts yet." : "No artifacts match your search."}
              </p>
              {notes.length === 0 && (
                <p className="text-xs text-default-400 mt-1">
                  Tap "New artifact" above, or open a task / event / trip and add one
                  there.
                </p>
              )}
            </CardBody>
          </Card>
        )}

        {onlyNote && (
          <div className="mb-2">
            <Button size="sm" variant="flat" onPress={() => setOnlyNote(null)}>
              Show all artifacts
            </Button>
          </div>
        )}
        <div className="flex flex-col gap-3">
          {editingId === "new" && (
            <Card>
              <CardBody className="p-4">
                <NoteEditor
                  autoFocus
                  onCancel={() => setEditingId(null)}
                  onSaved={() => {
                    setEditingId(null);
                    void loadAll();
                  }}
                />
              </CardBody>
            </Card>
          )}
          {filtered.map((n) => {
            if (editingId === n.id) {
              return (
                <Card key={n.id} className="ring-2 ring-primary/40">
                  <CardBody className="p-4">
                    <NoteEditor
                      editing={n}
                      height={Math.min(720, Math.max(320, (n.content?.split("\n").length ?? 10) * 22))}
                      onCancel={() => setEditingId(null)}
                      onSaved={() => {
                        setEditingId(null);
                        void loadAll();
                      }}
                    />
                  </CardBody>
                </Card>
              );
            }
            const ptype = n.parentType as NoteParentType | null;
            return (
              <Card key={n.id}>
                <CardHeader className="flex items-start justify-between px-4 pt-3 pb-1 gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      {n.title && (
                        <p className="text-sm font-semibold truncate">{n.title}</p>
                      )}
                      {ptype && (
                        <Chip
                          size="sm"
                          variant="flat"
                          color={PARENT_COLORS[ptype]}
                        >
                          {PARENT_LABELS[ptype]}: {parentLabel(n)}
                        </Chip>
                      )}
                      {noteOwnerIds(n).length > 0 && (
                        <Chip size="sm" variant="bordered">
                          {noteOwnerLabel(n, people)}
                        </Chip>
                      )}
                    </div>
                    <p className="text-xs text-default-400 mt-0.5">
                      Updated{" "}
                      {new Date(n.updatedAt ?? n.createdAt).toLocaleString(
                        undefined,
                        {
                          month: "short",
                          day: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        }
                      )}
                    </p>
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <Button
                      size="sm"
                      isIconOnly
                      variant="light"
                      onPress={() => openEdit(n)}
                    >
                      <FaPen size={10} />
                    </Button>
                    <Button
                      size="sm"
                      isIconOnly
                      variant="light"
                      color="danger"
                      onPress={() => handleDelete(n)}
                    >
                      <FaTrash size={10} />
                    </Button>
                  </div>
                </CardHeader>
                <CardBody className="px-4 pt-0 pb-3">
                  {/* Double-click the text to edit it there (links still open on a single click). */}
                  {isPageNote(n) ? (
                    <NotePageFrame noteId={n.id} html={n.content ?? ""} pageState={n.pageState} />
                  ) : (
                    <div data-color-mode="light" className="text-sm" onDoubleClick={() => openEdit(n)}>
                      <Markdown source={n.content ?? ""} />
                    </div>
                  )}
                </CardBody>
              </Card>
            );
          })}
        </div>

      </div>
    </DefaultLayout>
  );
}
