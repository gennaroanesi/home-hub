"use client";

// Settings → Home Assistant: can Home Hub reach HA (camera pictures, device
// states and controls go through it, via the Nabu Casa URL), and is HA still
// reporting camera events? /api/ha/status checks the first live; the recent
// camera events show the second, and which pictures failed. "Redo failed
// pictures" takes them again from Protect's recording (/api/ha/redo-picture).
// The twin of components/whatsapp-health.tsx; verdict in lib/ha-health.ts.

import React, { useCallback, useEffect, useState } from "react";
import { generateClient } from "aws-amplify/data";
import { Button } from "@heroui/button";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { Chip } from "@heroui/chip";
import { addToast } from "@heroui/react";
import { FaHome, FaSync, FaCamera } from "react-icons/fa";

import type { Schema } from "@/amplify/data/resource";
import { callOp } from "@/lib/ops-client";
import { type CameraEventLite, type HaStatus, cameraSignal, haVerdict, unreachedEvent } from "@/lib/ha-health";
import { sinceLabel as ago } from "@/lib/whatsapp-health";

const client = generateClient<Schema>({ authMode: "userPool" });
const LEVEL_COLOR = { ok: "success", warn: "warning", down: "danger" } as const;

type Ev = CameraEventLite & { id: string };

export function HaHealth() {
  const [status, setStatus] = useState<HaStatus | null>(null);
  const [events, setEvents] = useState<Ev[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [redo, setRedo] = useState<{ done: number; total: number } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [s, ev] = await Promise.all([
      fetch("/api/ha/status")
        .then((r) => (r.ok ? r.json() : { configured: true, api: { ok: false, error: `status HTTP ${r.status}` } }))
        .catch((e) => ({ configured: true, api: { ok: false, error: String(e) } })),
      callOp(client, "list_camera_events", { days: 7 })
        .then((r) => ("error" in r ? null : (r.result.events as Ev[])))
        .catch(() => null),
    ]);
    setStatus(s);
    setEvents(ev);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const verdict = status ? haVerdict(status, events) : null;
  // While it's down, check again every 30 seconds.
  useEffect(() => {
    if (!verdict || verdict.level !== "down") return;
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [verdict?.level, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const cams = events ? cameraSignal(events) : null;
  const failed = (events ?? []).filter((e) => unreachedEvent(e));

  async function redoPictures() {
    setRedo({ done: 0, total: failed.length });
    let fixed = 0;
    for (const [i, e] of failed.entries()) {
      const r = await fetch("/api/ha/redo-picture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ eventId: e.id }) });
      const body = await r.json().catch(() => ({}));
      if (r.ok && body.picture) fixed++;
      setRedo({ done: i + 1, total: failed.length });
    }
    setRedo(null);
    addToast({ title: `${fixed} of ${failed.length} pictures redone`, description: fixed < failed.length ? "The rest still couldn't be fetched (or Protect no longer has the clip)." : undefined, color: fixed ? "success" : "warning" });
    void load();
  }

  return (
    <Card className="mt-4">
      <CardHeader className="px-4 pt-4 pb-0 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FaHome className="text-primary" />
          <p className="text-sm font-semibold">Home Assistant</p>
          {verdict && (
            <Chip size="sm" variant="flat" color={LEVEL_COLOR[verdict.level]}>
              {verdict.level === "ok" ? "Healthy" : verdict.level === "warn" ? "Check" : "Down"}
            </Chip>
          )}
        </div>
        <Button size="sm" variant="light" isIconOnly onPress={() => void load()} isLoading={loading} aria-label="Check again">
          <FaSync size={11} />
        </Button>
      </CardHeader>
      <CardBody className="px-4 py-3 space-y-3 text-sm">
        {!status ? (
          <p className="text-default-400">Checking…</p>
        ) : (
          <>
            {verdict && (
              <div>
                <p className="font-medium">{verdict.title}</p>
                <p className="text-default-500 text-xs mt-0.5">{verdict.detail}</p>
              </div>
            )}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
              <dt className="text-default-400">Address</dt>
              <dd className="break-all">{status.host ?? "—"}</dd>
              <dt className="text-default-400">Home Hub → HA</dt>
              <dd className="break-words">{status.api?.ok ? `answers${status.api.ms != null ? ` in ${(status.api.ms / 1000).toFixed(1)} s` : ""}${status.api.version ? ` · ${status.api.version}` : ""}` : (status.api?.error ?? "—")}</dd>
              <dt className="text-default-400">UniFi Protect</dt>
              <dd>{status.protect ? (status.protect.ok ? "loaded" : (status.protect.state ?? "not loaded")) : "—"}</dd>
              <dt className="text-default-400">HA → Home Hub (last camera event)</dt>
              <dd>{events ? ago(cams?.lastEventAt) : "—"}</dd>
              <dt className="text-default-400">Last picture</dt>
              <dd>{events ? ago(cams?.lastPictureAt) : "—"}</dd>
            </dl>
            {!!status.errors?.length && <p className="text-xs text-default-400">{status.errors.join(" · ")}</p>}
            {failed.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button size="sm" variant="flat" startContent={<FaCamera size={10} />} isLoading={!!redo} isDisabled={!status.api?.ok || !!redo} onPress={() => void redoPictures()}>
                  {redo ? `Redoing ${redo.done}/${redo.total}…` : `Redo ${failed.length} failed picture${failed.length === 1 ? "" : "s"}`}
                </Button>
                {!status.api?.ok && <span className="text-xs text-default-400">Once Home Assistant answers again.</span>}
              </div>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}
