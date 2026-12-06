"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { useRouter } from "next/router";
import { Button } from "@heroui/button";
import { Input } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { Chip } from "@heroui/chip";
import {
  FaArrowLeft,
  FaDownload,
  FaTrash,
  FaFilePdf,
  FaImage,
  FaFile,
  FaFileArchive,
  FaFileAudio,
  FaFileVideo,
  FaSearch,
} from "react-icons/fa";

import DefaultLayout from "@/layouts/default";
import { photoUrl, originalPhotoUrl } from "@/lib/image-loader";
import { openFile } from "@/components/file-links";
import { attachmentKind } from "@/lib/attachment-types";
import { listAllPages } from "@/lib/list-all";
import { callOp } from "@/lib/ops-client";
import type { Schema } from "@/amplify/data/resource";
import { loginHref } from "@/lib/login-redirect";
import { useUrlState } from "@/components/use-url-state";
import {
  ATTACHMENT_PARENT_LABELS as PARENT_TYPE_LABELS,
  attachmentParents,
  filterAttachments,
  formatFileSize as formatSize,
  type AttachmentParent as ParentInfo,
} from "@/lib/attachment-list";

const client = generateClient<Schema>({ authMode: "userPool" });

type Attachment = Schema["homeAttachment"]["type"];

const ALL = "all";

const PARENT_TYPE_COLORS: Record<string, string> = {
  TRIP: "primary",
  TRIP_LEG: "primary",
  RESERVATION: "secondary",
  EVENT: "success",
  TASK: "warning",
  VISIT: "success",
  LAB_RESULT: "success",
  CARE_ITEM: "success",
  PREGNANCY: "success",
  PERSON: "default",
  PET: "secondary",
  PET_MEDICATION: "secondary",
  PET_VACCINE: "secondary",
};

function fileIcon(contentType: string | null | undefined) {
  switch (attachmentKind(contentType)) {
    case "image":
      return <FaImage size={14} />;
    case "pdf":
      return <FaFilePdf size={14} />;
    case "video":
      return <FaFileVideo size={14} />;
    case "audio":
      return <FaFileAudio size={14} />;
    case "archive":
      return <FaFileArchive size={14} />;
    default:
      return <FaFile size={14} />;
  }
}

function isImage(contentType: string | null | undefined): boolean {
  return !!contentType?.startsWith("image/");
}

export default function AttachmentsPage() {
  const router = useRouter();
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [parentMap, setParentMap] = useState<Record<string, ParentInfo>>({});
  const [loading, setLoading] = useState(true);
  // Search and type live in the URL (?q ?type): a refresh keeps them.
  const [search, setSearch] = useUrlState("q");
  const [filterType, setFilterType] = useUrlState("type", ALL);

  useEffect(() => {
    checkAuth();
  }, []);

  async function checkAuth() {
    try {
      await getCurrentUser();
      await loadAll();
    } catch {
      router.push(loginHref());
    }
  }

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      // Fetch attachments + all potential parent entities in parallel.
      // Paged — a single .list() silently truncates at the 1 MB page.
      const [
        attachRows,
        trips,
        legs,
        reservations,
        events,
        tasks,
        visits,
        labs,
        careItems,
        pregnancies,
        people,
        pets,
        petMeds,
        petVaccines,
      ] = await Promise.all([
        listAllPages<Attachment>(client.models.homeAttachment),
        listAllPages<Schema["homeTrip"]["type"]>(client.models.homeTrip),
        listAllPages<Schema["homeTripLeg"]["type"]>(client.models.homeTripLeg),
        listAllPages<Schema["homeTripReservation"]["type"]>(client.models.homeTripReservation),
        listAllPages<Schema["homeCalendarEvent"]["type"]>(client.models.homeCalendarEvent),
        listAllPages<Schema["homeTask"]["type"]>(client.models.homeTask),
        listAllPages<Schema["homeMedicalVisit"]["type"]>(client.models.homeMedicalVisit),
        listAllPages<Schema["homeLabResult"]["type"]>(client.models.homeLabResult),
        listAllPages<Schema["homeCareItem"]["type"]>(client.models.homeCareItem),
        listAllPages<Schema["homePregnancy"]["type"]>(client.models.homePregnancy),
        listAllPages<Schema["homePerson"]["type"]>(client.models.homePerson),
        listAllPages<Schema["homePet"]["type"]>(client.models.homePet),
        listAllPages<Schema["homePetMedication"]["type"]>(client.models.homePetMedication),
        listAllPages<Schema["homePetVaccine"]["type"]>(client.models.homePetVaccine),
      ]);

      setAttachments(
        attachRows.sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        )
      );

      const map = attachmentParents({ trips, legs, reservations, events, tasks, visits, labs, careItems, pregnancies, people, pets, petMeds, petVaccines });

      setParentMap(map);
    } catch (err) {
      console.error("Failed to load attachments:", err);
    }
    setLoading(false);
  }, []);

  async function handleDelete(att: Attachment) {
    if (!confirm(`Delete "${att.caption || att.filename}"?`)) return;
    try {
      const res = await callOp(client, "delete_attachment", { attachmentId: att.id });
      if ("error" in res) throw new Error(res.error);
      setAttachments((prev) => prev.filter((a) => a.id !== att.id));
    } catch (err) {
      alert(`Couldn't delete: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const filtered = useMemo(() => filterAttachments(attachments, { type: filterType, q: search }, parentMap), [attachments, filterType, search, parentMap]);

  return (
    <DefaultLayout>
      <div className="max-w-6xl mx-auto px-4 py-10">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <Button size="sm" isIconOnly variant="light" onPress={() => router.push("/")}>
              <FaArrowLeft />
            </Button>
            <div>
              <h1 className="text-2xl font-bold text-foreground">Attachments</h1>
              <p className="text-xs text-default-400">
                {filtered.length} of {attachments.length} files
              </p>
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="flex gap-2 mb-4 flex-wrap">
          <Input
            size="sm"
            placeholder="Search by filename, caption, or parent name…"
            value={search}
            onValueChange={setSearch}
            startContent={<FaSearch size={12} className="text-default-400" />}
            className="flex-1 min-w-[200px]"
            isClearable
            onClear={() => setSearch("")}
          />
          <Select
            size="sm"
            label="Type"
            selectedKeys={[filterType]}
            onChange={(e) => setFilterType(e.target.value || ALL)}
            className="max-w-[160px]"
          >
            <>
              <SelectItem key={ALL}>All types</SelectItem>
              {Object.entries(PARENT_TYPE_LABELS).map(([key, label]) => (
                <SelectItem key={key}>{label}</SelectItem>
              )) as any}
            </>
          </Select>
        </div>

        {/* List */}
        {loading && (
          <p className="text-center text-default-400 py-10">Loading…</p>
        )}

        {!loading && filtered.length === 0 && (
          <Card>
            <CardBody className="px-4 py-10 text-center">
              <p className="text-sm text-default-500">
                {attachments.length === 0
                  ? "No attachments yet. Upload files from trips, tasks, or calendar events."
                  : "No attachments match your search."}
              </p>
            </CardBody>
          </Card>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 items-start">
          {filtered.map((att) => {
            const parent = parentMap[att.parentId];
            return (
              <Card key={att.id}>
                <CardBody className="flex flex-row items-center gap-3 px-4 py-3">
                  {/* Thumbnail / icon */}
                  {isImage(att.contentType) ? (
                    <a
                      href={originalPhotoUrl(att.s3Key)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0"
                      onClick={(e) => {
                        e.preventDefault();
                        void openFile(att.s3Key, originalPhotoUrl(att.s3Key));
                      }}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={photoUrl(att.s3Key, 80, 70)}
                        alt={att.caption ?? att.filename}
                        className="w-12 h-12 object-cover rounded"
                      />
                    </a>
                  ) : (
                    <div className="w-12 h-12 flex items-center justify-center bg-default-100 rounded text-default-500 shrink-0">
                      {fileIcon(att.contentType)}
                    </div>
                  )}

                  {/* Info */}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">
                      {att.caption ?? att.filename}
                    </p>
                    <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                      {parent && (
                        <Chip
                          size="sm"
                          variant="flat"
                          color={PARENT_TYPE_COLORS[att.parentType ?? ""] as any}
                          className="cursor-pointer"
                          onClick={() => parent.href && router.push(parent.href)}
                        >
                          {parent.name}
                        </Chip>
                      )}
                      <span className="text-[10px] text-default-400">
                        {att.caption ? att.filename : ""}{" "}
                        {formatSize(att.sizeBytes)}
                      </span>
                    </div>
                    <p className="text-[10px] text-default-300 mt-0.5">
                      {new Date(att.createdAt).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                      {att.uploadedBy ? ` · ${att.uploadedBy}` : ""}
                    </p>
                  </div>

                  {/* Actions */}
                  <Button
                    size="sm"
                    isIconOnly
                    variant="light"
                    aria-label="Open"
                    onPress={() => void openFile(att.s3Key, isImage(att.contentType) ? originalPhotoUrl(att.s3Key) : undefined)}
                  >
                    <FaDownload size={12} />
                  </Button>
                  <Button
                    size="sm"
                    isIconOnly
                    variant="light"
                    color="danger"
                    onPress={() => handleDelete(att)}
                  >
                    <FaTrash size={12} />
                  </Button>
                </CardBody>
              </Card>
            );
          })}
        </div>
      </div>
    </DefaultLayout>
  );
}
