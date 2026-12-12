"use client";

// The message log (Settings → WhatsApp → Message log): every WhatsApp message
// sent to Janet and what happened to it (lib/janet-log.ts, read through
// list_janet_messages), with a re-run for the ones she never answered.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { generateClient } from "aws-amplify/data";
import { useRouter } from "next/router";
import { Button } from "@heroui/button";
import { Card, CardBody } from "@heroui/card";
import { Chip } from "@heroui/chip";
import { Tab, Tabs } from "@heroui/tabs";
import { addToast } from "@heroui/react";
import { FaArrowLeft, FaRedo, FaSync } from "react-icons/fa";

import DefaultLayout from "@/layouts/default";
import { callOp } from "@/lib/ops-client";
import type { OpOutput } from "@/lib/ops/registry";
import { useUrlState } from "@/components/use-url-state";
import { STATE_TONE, type MessageState } from "@/lib/janet-log";

const client = generateClient({ authMode: "userPool" });

type Log = OpOutput<"list_janet_messages">;
type Msg = Log["messages"][number];

const SHOWS = [
  { key: "all", label: "All" },
  { key: "problems", label: "Problems" },
  { key: "for_janet", label: "Sent to Janet" },
  { key: "ignored", label: "Not for Janet" },
] as const;
const DAYS = ["1", "7", "30", "90"];

const TONE_COLOR = { ok: "success", busy: "primary", muted: "default", problem: "danger" } as const;

function seconds(s: number | null): string | null {
  if (s == null) return null;
  return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`;
}

function when(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function Row({ m, onRetry, busy }: { m: Msg; onRetry: (m: Msg) => void; busy: boolean }) {
  const tone = STATE_TONE[m.state as MessageState] ?? "muted";
  const timing = [
    m.waitSeconds != null && m.waitSeconds > 5 ? `waited ${seconds(m.waitSeconds)}` : null,
    m.turnSeconds != null ? `Janet ${seconds(m.turnSeconds)}` : null,
    m.sendSeconds != null && m.sendSeconds > 5 ? `sent after ${seconds(m.sendSeconds)}` : null,
  ].filter(Boolean);
  return (
    <Card shadow="sm" className={tone === "muted" ? "opacity-75" : ""}>
      <CardBody className="px-4 py-3 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-default-500">
          <span className="font-medium text-default-700">{m.from}</span>
          <span>· {m.where === "direct" ? "Direct" : "Family group"}</span>
          <span>· {when(m.at)}</span>
          <Chip size="sm" variant="flat" color={TONE_COLOR[tone]} className="ml-auto">
            {m.label}
          </Chip>
        </div>
        <p className="text-sm whitespace-pre-wrap break-words">{m.text || <span className="text-default-400">(no text)</span>}</p>
        {m.why && <p className={`text-xs ${tone === "problem" ? "text-danger" : "text-default-500"}`}>{m.why}</p>}
        {m.reply && (
          <p className="text-xs text-default-500 border-l-2 border-default-200 pl-2 line-clamp-3 whitespace-pre-wrap">
            <span className="font-medium">Janet:</span> {m.reply}
          </p>
        )}
        {(timing.length > 0 || m.retryCount > 0 || m.retryable) && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-default-400">
            {timing.length > 0 && <span>{timing.join(" · ")}</span>}
            {m.retryCount > 0 && <span>· run again {m.retryCount}×</span>}
            {m.retryable && (
              <Button size="sm" variant="flat" color="primary" className="ml-auto" startContent={<FaRedo size={10} />} isLoading={busy} onPress={() => onRetry(m)}>
                {m.state === "IGNORED" ? "Send to Janet" : "Run again"}
              </Button>
            )}
          </div>
        )}
      </CardBody>
    </Card>
  );
}

export default function JanetMessagesPage() {
  const router = useRouter();
  const [show, setShow] = useUrlState("show", "all");
  const [days, setDays] = useUrlState("days", "7");
  const [log, setLog] = useState<Log | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await callOp(client, "list_janet_messages", { days: Number(days) || 7, show: show as (typeof SHOWS)[number]["key"] });
    setLoading(false);
    if ("error" in r) setError(r.error);
    else {
      setError(null);
      setLog(r.result);
    }
  }, [days, show]);

  useEffect(() => {
    void load();
  }, [load]);

  // Follow messages in flight until they settle.
  const inFlight = useMemo(() => (log?.messages ?? []).some((m) => ["QUEUED", "WORKING", "ANSWERED"].includes(m.state)), [log]);
  useEffect(() => {
    if (!inFlight) return;
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [inFlight, load]);

  async function retry(m: Msg) {
    setRetrying(m.id);
    const r = await callOp(client, "retry_janet_message", { id: m.id });
    setRetrying(null);
    if ("error" in r) addToast({ title: "Couldn't run it again", description: r.error, color: "danger" });
    else addToast({ title: "Sent to Janet", description: "She'll answer in the same chat.", color: "success" });
    void load();
  }

  const counts = log?.counts ?? {};
  const problems = (counts.NOT_PICKED_UP ?? 0) + (counts.STOPPED ?? 0) + (counts.FAILED ?? 0) + (counts.NOT_DELIVERED ?? 0);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  return (
    <DefaultLayout>
      <div className="max-w-5xl mx-auto px-4 py-8 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" isIconOnly variant="light" onPress={() => router.push("/admin/settings")} aria-label="Back to Settings">
            <FaArrowLeft />
          </Button>
          <h1 className="text-2xl font-bold">Messages to Janet</h1>
          <Button size="sm" isIconOnly variant="light" onPress={() => void load()} isLoading={loading} aria-label="Refresh">
            <FaSync />
          </Button>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Tabs size="sm" selectedKey={show} onSelectionChange={(k) => setShow(String(k))} aria-label="Show">
              {SHOWS.map((s) => (
                <Tab key={s.key} title={s.key === "problems" && problems ? `${s.label} (${problems})` : s.label} />
              ))}
            </Tabs>
            <Tabs size="sm" selectedKey={days} onSelectionChange={(k) => setDays(String(k))} aria-label="Days">
              {DAYS.map((d) => (
                <Tab key={d} title={d === "1" ? "Today" : `${d} days`} />
              ))}
            </Tabs>
          </div>
        </div>
        <p className="text-sm text-default-500">
          WhatsApp messages Janet got, and what happened to each. Direct messages show only to whoever sent them.
          {log && ` ${total} in the period${problems ? `, ${problems} never answered or not delivered` : ""}.`}
        </p>
        {error && <p className="text-sm text-danger">{error}</p>}
        <div className={`space-y-2 ${loading && log ? "opacity-70" : ""}`}>
          {log && log.messages.length === 0 && <p className="text-sm text-default-400">Nothing here for this period.</p>}
          {log?.messages.map((m) => <Row key={m.id} m={m} onRetry={retry} busy={retrying === m.id} />)}
        </div>
      </div>
    </DefaultLayout>
  );
}
