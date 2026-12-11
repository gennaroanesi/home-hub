"use client";

// Doorbell / camera events (Unifi Protect through Home Assistant, docs/cameras.md):
// rings, people, packages and vehicles with a snapshot and who it was, and the
// visitors the cameras keep seeing (name the UPS driver, or forget someone).
// Reads through list_camera_events / list_camera_visitors; snapshots through
// signed /api/files/link links.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { generateClient } from "aws-amplify/data";
import { Button } from "@heroui/button";
import { Card, CardBody } from "@heroui/card";
import { Chip } from "@heroui/chip";
import { Input } from "@heroui/input";
import { Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "@heroui/modal";
import { Spinner } from "@heroui/spinner";
import { Switch } from "@heroui/switch";
import { Tab, Tabs } from "@heroui/tabs";
import { addToast } from "@heroui/react";
import { FaSync, FaTrash, FaUserTag, FaVideo } from "react-icons/fa";

import DefaultLayout from "@/layouts/default";
import type { Schema } from "@/amplify/data/resource";
import { callOp } from "@/lib/ops-client";
import type { OpOutput } from "@/lib/ops/registry";
import { listAllPages } from "@/lib/list-all";
import { isHouseholdMember } from "@/lib/household";
import { useUrlDetail, useUrlList, useUrlState } from "@/components/use-url-state";
import { ShareLinkButton } from "@/components/share-link";
import { useFileLinks } from "@/components/file-links";
import { SearchSelect, type SearchOption } from "@/components/search-select";
import { CAMERA_KINDS, cameraThumbKey, type CameraKind } from "@/lib/cameras";

const client = generateClient<Schema>({ authMode: "userPool" });

type CameraEvent = OpOutput<"list_camera_events">["events"][number];
type Visitor = OpOutput<"list_camera_visitors">["visitors"][number];

const KIND_LABEL: Record<CameraKind, string> = { RING: "Rings", PERSON: "People", PACKAGE: "Packages", VEHICLE: "Vehicles", ANIMAL: "Animals", MOTION: "Motion" };
const DAY_OPTIONS = ["1", "7", "30", "90"];

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const dayLabel = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const yest = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yest.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
};

function whoChip(e: CameraEvent) {
  if (e.who === "household") return <Chip size="sm" color="success" variant="flat">{e.personName}</Chip>;
  if (e.who === "person") return <Chip size="sm" color="primary" variant="flat">{e.personName}</Chip>;
  if (e.who === "visitor") {
    if (e.visitorName) return <Chip size="sm" color="secondary" variant="flat">{e.visitorName}</Chip>;
    return <Chip size="sm" color={e.visitorStatus === "FREQUENT" ? "warning" : "default"} variant="flat">{e.visitorStatus === "FREQUENT" ? "Frequent visitor" : "Unknown"}</Chip>;
  }
  return null;
}

export default function CamerasPage() {
  const [tab, setTab] = useUrlState("tab", "events");
  const [days, setDays] = useUrlState("days", "7");
  const [kinds, setKinds] = useUrlList("kind");
  // Detections the picture didn't back (nothing seen), hidden unless asked for.
  const [showUnconfirmed, setShowUnconfirmed] = useUrlState("unconfirmed");
  const [events, setEvents] = useState<CameraEvent[]>([]);
  const [visitors, setVisitors] = useState<Visitor[]>([]);
  const [counts, setCounts] = useState({ unknown: 0, frequent: 0, named: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<CameraEvent | null>(null);
  const [options, setOptions] = useState<SearchOption[]>([]);
  // People a visitor can turn out to be (household first).
  const [people, setPeople] = useState<SearchOption[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ev, vi] = await Promise.all([
        callOp(client, "list_camera_events", { days: Number(days) || 7, limit: 500, unconfirmed: "show" }),
        callOp(client, "list_camera_visitors", {}),
      ]);
      if ("error" in ev) throw new Error(ev.error);
      if ("error" in vi) throw new Error(vi.error);
      setEvents(ev.result.events);
      setVisitors(vi.result.visitors);
      setCounts(vi.result.counts);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    load();
  }, [load]);

  // Contacts and businesses a visitor can be named after.
  useEffect(() => {
    (async () => {
      const [folks, biz] = await Promise.all([listAllPages<any>(client.models.homePerson), listAllPages<any>(client.models.homeBusiness)]); // eslint-disable-line @typescript-eslint/no-explicit-any
      setOptions([
        ...biz.map((b) => ({ key: `b:${b.id}`, label: b.name, detail: "Business" })),
        ...folks.filter((p) => !isHouseholdMember(p)).map((p) => ({ key: `c:${p.id}`, label: p.name, detail: "Contact" })),
      ].sort((a, b) => a.label.localeCompare(b.label)));
      setPeople(
        folks
          .map((p) => ({ key: `p:${p.id}`, label: p.name, detail: isHouseholdMember(p) ? "Household" : "Contact" }))
          .sort((a, b) => Number(b.detail === "Household") - Number(a.detail === "Household") || a.label.localeCompare(b.label)),
      );
    })().catch(() => undefined);
  }, []);

  const setEventParam = useUrlDetail("event", events, !loading, (e) => setOpen(e));
  const openEvent = (e: CameraEvent | null) => {
    setOpen(e);
    setEventParam(e?.id ?? null);
  };

  const unconfirmedCount = useMemo(() => events.filter((e) => e.confirmed === false).length, [events]);
  const shown = useMemo(
    () => events.filter((e) => (!kinds.length || kinds.includes(e.kind)) && (showUnconfirmed === "1" || e.confirmed !== false)),
    [events, kinds, showUnconfirmed],
  );
  const byDay = useMemo(() => {
    const out: { day: string; rows: CameraEvent[] }[] = [];
    for (const e of shown) {
      const d = dayLabel(e.occurredAt);
      const last = out[out.length - 1];
      if (last?.day === d) last.rows.push(e);
      else out.push({ day: d, rows: [e] });
    }
    return out;
  }, [shown]);

  // The lists show each snapshot's small copy (the full picture only when opened).
  const linkKeys = useMemo(
    () => [...shown.slice(0, 200).flatMap((e) => (e.snapshotKey ? [cameraThumbKey(e.snapshotKey), e.snapshotKey] : [])), ...visitors.map((v) => v.photoKey ?? "")].filter(Boolean),
    [shown, visitors],
  );
  const links = useFileLinks(linkKeys);

  const removeEvent = async (e: CameraEvent) => {
    const r = await callOp(client, "delete_camera_event", { eventId: e.id });
    if ("error" in r) return addToast({ title: "Couldn't delete", description: r.error, color: "danger" });
    setEvents((list) => list.filter((x) => x.id !== e.id));
    openEvent(null);
  };

  return (
    <DefaultLayout>
      <div className="max-w-6xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-4 gap-2">
          <div className="flex items-center gap-3">
            <FaVideo className="text-primary" size={20} />
            <div>
              <h1 className="text-2xl font-bold text-foreground">Cameras</h1>
              <p className="text-xs text-default-400">Doorbell events from Home Assistant · kept 90 days</p>
            </div>
          </div>
          <Button size="sm" variant="flat" startContent={<FaSync size={12} className={loading ? "animate-spin" : ""} />} onPress={load} isDisabled={loading}>
            Refresh
          </Button>
        </div>

        {error && <p className="text-danger text-sm mb-3">{error}</p>}

        <Tabs selectedKey={tab} onSelectionChange={(k) => setTab(String(k) === "events" ? null : String(k))} size="sm" className="mb-3">
          <Tab key="events" title="Events" />
          <Tab key="visitors" title={counts.frequent ? `Visitors (${counts.frequent} to name)` : "Visitors"} />
        </Tabs>

        {tab !== "visitors" ? (
          <>
            <div className="flex flex-wrap items-center gap-2 mb-4">
              {DAY_OPTIONS.map((d) => (
                <Chip key={d} variant={days === d ? "solid" : "flat"} color={days === d ? "primary" : "default"} className="cursor-pointer" onClick={() => setDays(d === "7" ? null : d)}>
                  {d === "1" ? "24 hours" : `${d} days`}
                </Chip>
              ))}
              <span className="mx-1 text-default-300">|</span>
              {CAMERA_KINDS.map((k) => {
                const on = kinds.includes(k);
                return (
                  <Chip key={k} variant={on ? "solid" : "flat"} color={on ? "secondary" : "default"} className="cursor-pointer" onClick={() => setKinds(on ? kinds.filter((x) => x !== k) : [...kinds, k])}>
                    {KIND_LABEL[k]}
                  </Chip>
                );
              })}
              {unconfirmedCount > 0 && (
                <>
                  <span className="mx-1 text-default-300">|</span>
                  <Chip
                    variant={showUnconfirmed === "1" ? "solid" : "flat"}
                    color={showUnconfirmed === "1" ? "warning" : "default"}
                    className="cursor-pointer"
                    onClick={() => setShowUnconfirmed(showUnconfirmed === "1" ? null : "1")}
                  >
                    Nothing seen ({unconfirmedCount})
                  </Chip>
                </>
              )}
            </div>
            {loading && !events.length ? (
              <Spinner />
            ) : !shown.length ? (
              <p className="text-default-400 text-sm">
                Nothing yet. Events show up here once Home Assistant reports them (see docs/cameras.md for the automation).
              </p>
            ) : (
              byDay.map(({ day, rows }) => (
                <div key={day} className="mb-5">
                  <h2 className="text-sm font-semibold text-default-500 mb-2">{day}</h2>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                    {rows.map((e) => (
                      <button key={e.id} type="button" onClick={() => openEvent(e)} className={`text-left rounded-lg overflow-hidden bg-content1 border border-default-200 hover:border-primary ${e.confirmed === false ? "opacity-60" : ""}`}>
                        <div className="aspect-video bg-default-100 flex items-center justify-center">
                          {e.snapshotKey && links[e.snapshotKey] ? (
                            <SnapshotThumb thumb={links[cameraThumbKey(e.snapshotKey)]} full={links[e.snapshotKey]} alt={e.summary} />
                          ) : (
                            <FaVideo className="text-default-300" />
                          )}
                        </div>
                        <div className="p-2">
                          <p className="text-xs font-medium line-clamp-2">{e.summary}</p>
                          <div className="flex items-center justify-between mt-1 gap-1">
                            <span className="text-[11px] text-default-400">{time(e.occurredAt)}</span>
                            {whoChip(e)}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ))
            )}
          </>
        ) : (
          <VisitorsTab visitors={visitors} links={links} options={options} people={people} reload={load} />
        )}
      </div>

      <Modal isOpen={!!open} onClose={() => openEvent(null)} size="3xl" scrollBehavior="inside">
        <ModalContent>
          {open && (
            <>
              <ModalHeader className="flex flex-col gap-0.5">
                <span>{open.summary}</span>
                <span className="text-xs font-normal text-default-400">
                  {open.cameraName} · {new Date(open.occurredAt).toLocaleString()} {open.notified ? "· notified" : ""}
                </span>
              </ModalHeader>
              <ModalBody>
                {open.snapshotKey && links[open.snapshotKey] ? (
                  <img src={links[open.snapshotKey]} alt={open.summary} className="w-full rounded-lg" />
                ) : (
                  <p className="text-sm text-default-400">{open.snapshotKey ? "Loading the snapshot…" : "No snapshot for this one."}</p>
                )}
                {open.problem && (
                  <p className="text-xs text-warning-600 bg-warning-50 rounded-md p-2 break-words">{open.problem}</p>
                )}
                <div className="flex items-center gap-2">
                  {whoChip(open)}
                  {open.confirmed === false && (
                    <Chip size="sm" color="warning" variant="flat">
                      Unifi saw a {open.kind.toLowerCase()}, the picture doesn&apos;t show one
                    </Chip>
                  )}
                </div>
                {open.labels && <p className="text-xs text-default-500">In the picture: {open.labels}</p>}
                {open.haAttributes && (
                  <details className="text-xs text-default-400">
                    <summary className="cursor-pointer">Home Assistant details</summary>
                    <pre className="whitespace-pre-wrap break-all mt-1">{JSON.stringify(open.haAttributes, null, 2)}</pre>
                  </details>
                )}
                {open.who === "visitor" && open.visitorId && (
                  <Button size="sm" variant="flat" startContent={<FaUserTag />} className="self-start" onPress={() => { openEvent(null); setTab("visitors"); }}>
                    {open.visitorName ? "Visitor details" : "Name this visitor"}
                  </Button>
                )}
              </ModalBody>
              <ModalFooter className="justify-between">
                <Button size="sm" color="danger" variant="light" startContent={<FaTrash />} onPress={() => removeEvent(open)}>
                  Delete
                </Button>
                <ShareLinkButton path={`/cameras?event=${open.id}`} title={open.summary} />
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </DefaultLayout>
  );
}

function visitorLabel(v: Visitor): string {
  const last = v.lastSeenAt ? new Date(v.lastSeenAt).toLocaleDateString([], { month: "short", day: "numeric" }) : null;
  return v.name ?? `Unknown visitor${last ? ` · last ${last}` : ""}`;
}

function VisitorsTab({ visitors, links, options, people, reload }: { visitors: Visitor[]; links: Record<string, string>; options: SearchOption[]; people: SearchOption[]; reload: () => void }) {
  const groups: { title: string; note: string; rows: Visitor[] }[] = [
    { title: "To name", note: "Seen on 3 or more days in the last 30. Name them to keep them (e.g. the UPS driver), or forget them.", rows: visitors.filter((v) => v.status === "FREQUENT") },
    { title: "Named", note: "Kept until you forget them.", rows: visitors.filter((v) => v.status === "NAMED") },
    { title: "Seen recently", note: "Strangers' faces are deleted 30 days after their last visit unless they become frequent.", rows: visitors.filter((v) => v.status === "UNKNOWN") },
  ];
  if (!visitors.length) return <p className="text-default-400 text-sm">No visitors yet.</p>;
  return (
    <div className="flex flex-col gap-6">
      {groups
        .filter((g) => g.rows.length)
        .map((g) => (
          <div key={g.title}>
            <h2 className="text-sm font-semibold">{g.title}</h2>
            <p className="text-xs text-default-400 mb-2">{g.note}</p>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 items-start">
              {g.rows.map((v) => (
                <VisitorCard
                  key={v.id}
                  v={v}
                  photo={v.photoKey ? links[v.photoKey] : undefined}
                  options={options}
                  sameAs={[...people, ...visitors.filter((o) => o.id !== v.id).map((o) => ({ key: `v:${o.id}`, label: visitorLabel(o), detail: "Visitor" }))]}
                  reload={reload}
                />
              ))}
            </div>
          </div>
        ))}
    </div>
  );
}

function VisitorCard({ v, photo, options, sameAs, reload }: { v: Visitor; photo?: string; options: SearchOption[]; sameAs: SearchOption[]; reload: () => void }) {
  const [same, setSame] = useState("");
  const [name, setName] = useState(v.name ?? "");
  const [linked, setLinked] = useState(v.businessId ? `b:${v.businessId}` : v.contactId ? `c:${v.contactId}` : "");
  const [notify, setNotify] = useState(v.notifyOnArrival);
  const [busy, setBusy] = useState(false);
  const dirty = name !== (v.name ?? "") || linked !== (v.businessId ? `b:${v.businessId}` : v.contactId ? `c:${v.contactId}` : "") || notify !== v.notifyOnArrival;

  const save = async () => {
    setBusy(true);
    const r = await callOp(client, "update_camera_visitor", {
      visitorId: v.id,
      name: name.trim() || null,
      businessId: linked.startsWith("b:") ? linked.slice(2) : null,
      contactId: linked.startsWith("c:") ? linked.slice(2) : null,
      notifyOnArrival: notify,
    });
    setBusy(false);
    if ("error" in r) return addToast({ title: "Couldn't save", description: r.error, color: "danger" });
    addToast({ title: "Saved", description: r.result.visitor.name ?? undefined });
    reload();
  };
  const forget = async () => {
    if (!window.confirm("Forget this visitor? Their face data and photo are deleted; past events stay as unknown.")) return;
    setBusy(true);
    const r = await callOp(client, "delete_camera_visitor", { visitorId: v.id });
    setBusy(false);
    if ("error" in r) return addToast({ title: "Couldn't forget", description: r.error, color: "danger" });
    reload();
  };

  // The same person as another visitor (merge) or someone we know (enrolled as their face).
  const merge = async () => {
    const pick = sameAs.find((o) => o.key === same);
    if (!pick) return;
    const isPerson = same.startsWith("p:");
    const what = isPerson
      ? `This visitor is ${pick.label}? Their face is added to ${pick.label}'s, so the cameras and photos recognize them, and their events become ${pick.label}'s.`
      : `Merge this visitor into "${pick.label}"? Their faces and events move over.`;
    if (!window.confirm(what)) return;
    setBusy(true);
    const r = isPerson
      ? await callOp(client, "camera_visitor_is_person", { visitorId: v.id, personId: same.slice(2) })
      : await callOp(client, "merge_camera_visitors", { visitorId: v.id, intoVisitorId: same.slice(2) });
    setBusy(false);
    if ("error" in r) return addToast({ title: "Couldn't merge", description: r.error, color: "danger" });
    addToast({ title: isPerson ? `Now recognized as ${pick.label}` : "Merged", description: pick.label });
    reload();
  };

  return (
    <Card shadow="sm">
      <CardBody className="flex flex-row gap-3">
        <div className="w-28 h-28 shrink-0 rounded-lg overflow-hidden bg-default-100 flex items-center justify-center">
          {photo ? <img src={photo} alt={v.name ?? "Visitor"} className="w-full h-full object-cover" /> : <FaUserTag className="text-default-300" />}
        </div>
        <div className="flex-1 min-w-0 flex flex-col gap-2">
          <p className="text-xs text-default-400">
            Seen on {v.daysSeen} day{v.daysSeen === 1 ? "" : "s"}
            {v.lastSeenAt ? ` · last ${new Date(v.lastSeenAt).toLocaleDateString([], { month: "short", day: "numeric" })}` : ""}
            {v.forgetOn ? ` · forgotten ${new Date(`${v.forgetOn}T12:00:00`).toLocaleDateString([], { month: "short", day: "numeric" })} unless they come back` : ""}
          </p>
          <Input size="sm" label="Name" placeholder="UPS driver" value={name} onValueChange={setName} />
          <SearchSelect size="sm" label="Contact or business" placeholder="Optional" value={linked} onChange={setLinked} options={options} />
          <Switch size="sm" isSelected={notify} onValueChange={setNotify}>
            <span className="text-xs">Notify when they walk up (rings and packages always do)</span>
          </Switch>
          <div className="flex gap-2 items-end">
            <SearchSelect size="sm" label="Same person as" placeholder="Someone we know, or another visitor" value={same} onChange={setSame} options={sameAs} className="flex-1" />
            <Button size="sm" variant="flat" onPress={merge} isDisabled={busy || !same}>
              Merge
            </Button>
          </div>
          <div className="flex gap-2 justify-end">
            <Button size="sm" variant="light" color="danger" onPress={forget} isDisabled={busy}>
              Forget
            </Button>
            <Button size="sm" color="primary" onPress={save} isDisabled={busy || (!dirty && v.status === "NAMED") || (!name.trim() && !linked)}>
              {v.status === "NAMED" ? "Save" : "Name"}
            </Button>
          </div>
        </div>
      </CardBody>
    </Card>
  );
}

/** A snapshot's small copy, or the full picture when it has none (older events, a live picture). */
function SnapshotThumb({ thumb, full, alt }: { thumb?: string; full: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  return <img src={thumb && !failed ? thumb : full} alt={alt} className="w-full h-full object-cover" loading="lazy" onError={() => setFailed(true)} />;
}
