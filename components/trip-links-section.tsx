"use client";

// A trip's linked vault documents and artifacts (list_trip_links /
// set_trip_links, lib/ops/trip-links.ts). Documents open on the Documents
// page (Duo there for sensitive ones); suggestions are the trip's people's
// travel documents not linked yet. Artifacts made on the trip are the
// NotesSection above; this links existing ones without moving them.

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { generateClient } from "aws-amplify/data";
import { Button } from "@heroui/button";
import { addToast } from "@heroui/toast";
import { FaFileAlt, FaLock, FaPlus, FaStickyNote, FaTimes } from "react-icons/fa";

import type { Schema } from "@/amplify/data/resource";
import { callOp, type OpCallResult } from "@/lib/ops-client";
import { SearchSelect } from "@/components/search-select";

const client = generateClient<Schema>({ authMode: "userPool" });

type Links = Extract<OpCallResult<"list_trip_links">, { result: unknown }>["result"];

export function TripLinksSection({ tripId }: { tripId: string }) {
  const [links, setLinks] = useState<Links | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await callOp(client, "list_trip_links", { tripId, withChoices: true });
    if ("error" in r) addToast({ title: "Couldn't load documents", description: r.error, color: "danger" });
    else setLinks(r.result);
  }, [tripId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function change(input: Omit<Parameters<typeof callOp<"set_trip_links">>[2], "tripId">) {
    setBusy(true);
    try {
      const r = await callOp(client, "set_trip_links", { tripId, ...input });
      if ("error" in r) addToast({ title: "Not saved", description: r.error, color: "danger" });
      else await load();
    } finally {
      setBusy(false);
    }
  }

  if (!links) return null;
  const linkedDocs = new Set(links.documents.map((d) => d.id));
  const linkedArtifacts = links.artifacts.filter((a) => a.via === "LINKED");
  const linkedNotes = new Set(linkedArtifacts.map((a) => a.id));
  const docOptions = (links.choices?.documents ?? [])
    .filter((d) => !linkedDocs.has(d.id))
    .map((d) => ({ key: d.id, label: d.title, detail: [d.type, d.sensitive ? "sensitive" : null].filter(Boolean).join(" · ") }));
  const artifactOptions = (links.choices?.artifacts ?? [])
    .filter((a) => !linkedNotes.has(a.id))
    .map((a) => ({ key: a.id, label: a.title, detail: a.format === "PAGE" ? "page" : undefined }));

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-sm font-semibold text-default-700 mb-2">Documents</h3>
        {links.documents.length === 0 && <p className="text-xs text-default-400 mb-2">No documents linked. Link passports, IDs or insurance to keep them with the trip (and offline on the phone).</p>}
        <ul className="flex flex-col gap-1 mb-2">
          {links.documents.map((d) => (
            <li key={d.id} className="flex items-center gap-2 text-sm">
              {d.sensitive ? <FaLock size={11} className="text-default-400" /> : <FaFileAlt size={11} className="text-default-400" />}
              <Link href={`/documents?doc=${d.id}`} className="hover:underline truncate">
                {d.title}
              </Link>
              {d.expiresDate && (
                <span className={`text-xs ${d.expiresBeforeTripEnds ? "text-danger" : "text-default-400"}`}>
                  {d.expiresBeforeTripEnds ? `expires ${d.expiresDate}, during the trip` : `expires ${d.expiresDate}`}
                </span>
              )}
              <Button size="sm" isIconOnly variant="light" className="ml-auto" aria-label={`Unlink ${d.title}`} isDisabled={busy} onPress={() => void change({ removeDocumentIds: [d.id] })}>
                <FaTimes size={10} />
              </Button>
            </li>
          ))}
        </ul>
        {links.suggestedDocuments.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 mb-2">
            <span className="text-xs text-default-500">Suggested:</span>
            {links.suggestedDocuments.map((d) => (
              <Button key={d.id} size="sm" variant="flat" startContent={<FaPlus size={9} />} isDisabled={busy} onPress={() => void change({ addDocumentIds: [d.id] })}>
                {d.title}
              </Button>
            ))}
          </div>
        )}
        <SearchSelect
          size="sm"
          aria-label="Link a document"
          placeholder="Link a document…"
          value=""
          options={docOptions}
          isDisabled={busy}
          onChange={(key) => key && void change({ addDocumentIds: [key] })}
        />
      </div>

      <div>
        <h3 className="text-sm font-semibold text-default-700 mb-2">Linked artifacts</h3>
        {linkedArtifacts.length === 0 && <p className="text-xs text-default-400 mb-2">Link an existing artifact (a city guide, a packing page) without moving it.</p>}
        <ul className="flex flex-col gap-1 mb-2">
          {linkedArtifacts.map((a) => (
            <li key={a.id} className="flex items-center gap-2 text-sm">
              <FaStickyNote size={11} className="text-default-400" />
              <Link href={`/notes?note=${a.id}`} className="hover:underline truncate">
                {a.title ?? "Untitled"}
              </Link>
              {a.preview && <span className="text-xs text-default-400 truncate">{a.preview}</span>}
              <Button size="sm" isIconOnly variant="light" className="ml-auto" aria-label={`Unlink ${a.title ?? "artifact"}`} isDisabled={busy} onPress={() => void change({ removeNoteIds: [a.id] })}>
                <FaTimes size={10} />
              </Button>
            </li>
          ))}
        </ul>
        <SearchSelect
          size="sm"
          aria-label="Link an artifact"
          placeholder="Link an artifact…"
          value=""
          options={artifactOptions}
          isDisabled={busy}
          onChange={(key) => key && void change({ addNoteIds: [key] })}
        />
      </div>
    </div>
  );
}
