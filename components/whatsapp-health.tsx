"use client";

// Settings → WhatsApp: is Janet's WhatsApp working? The bot (ECS task +
// Baileys linked device) is checked through /api/whatsapp/status, the
// outbound queue directly (messages waiting / failed), with buttons to
// restart the bot, link it again, and the QR when it needs a scan.
// Verdict rules: lib/whatsapp-health.ts.

import React, { useCallback, useEffect, useState } from "react";
import { generateClient } from "aws-amplify/data";
import { Button } from "@heroui/button";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { Chip } from "@heroui/chip";
import { addToast } from "@heroui/react";
import { FaWhatsapp, FaSync, FaRedo, FaLink } from "react-icons/fa";

import type { Schema } from "@/amplify/data/resource";
import { type WhatsappStatus, whatsappVerdict } from "@/lib/whatsapp-health";

const client = generateClient<Schema>({ authMode: "userPool" });

type QueueRow = { id: string; text: string; kind?: string | null; target?: string | null; createdAt: string; error?: string | null };

const QUERY = `query Q($status: HomeOutboundMessageStatus!, $nextToken: String) {
  listHomeOutboundMessageByStatus(status: $status, limit: 1000, nextToken: $nextToken) {
    items { id text kind target createdAt error }
    nextToken
  }
}`;

async function byStatus(status: "PENDING" | "FAILED"): Promise<QueueRow[]> {
  const out: QueueRow[] = [];
  let nextToken: string | null = null;
  do {
    const res: any = await client.graphql({ query: QUERY, variables: { status, nextToken } }); // eslint-disable-line @typescript-eslint/no-explicit-any
    const conn = res?.data?.listHomeOutboundMessageByStatus;
    out.push(...(conn?.items ?? []));
    nextToken = conn?.nextToken ?? null;
  } while (nextToken);
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function ago(iso: string | null | undefined): string {
  if (!iso) return "—";
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

const LEVEL_COLOR = { ok: "success", warn: "warning", down: "danger" } as const;

export function WhatsappHealth() {
  const [status, setStatus] = useState<WhatsappStatus | null>(null);
  const [pending, setPending] = useState<QueueRow[]>([]);
  const [failed, setFailed] = useState<QueueRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [qrKey, setQrKey] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    const [s, p, f] = await Promise.all([
      fetch("/api/whatsapp/status").then((r) => (r.ok ? r.json() : { configured: true, errors: [`status ${r.status}`] })).catch((e) => ({ configured: true, errors: [String(e)] })),
      byStatus("PENDING").catch(() => []),
      byStatus("FAILED").catch(() => []),
    ]);
    setStatus(s);
    setPending(p);
    setFailed(f.slice(-5).reverse());
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // While it's linking or starting, check again every 15 seconds.
  const verdict = status ? whatsappVerdict(status, { pending: pending.length, oldestPendingAt: pending[0]?.createdAt ?? null }) : null;
  useEffect(() => {
    if (!verdict || verdict.level === "ok") return;
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [verdict?.level, load]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(action: "restart" | "relink") {
    if (action === "relink" && !confirm("Unlink the bot from WhatsApp and show a new QR? Janet stops sending until it's scanned.")) return;
    setBusy(action);
    const r = await fetch("/api/whatsapp/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
    const body = await r.json().catch(() => ({}));
    setBusy(null);
    if (!r.ok) {
      addToast({ title: "Didn't work", description: body.error ?? `HTTP ${r.status}`, color: "danger" });
      return;
    }
    addToast({ title: action === "restart" ? "Restarting the bot" : "Unlinked: a new QR is on its way", description: "A new task takes a minute or two to start.", color: "success" });
    setTimeout(() => void load(), 5000);
  }

  const h = status?.health;
  return (
    <Card className="mt-4">
      <CardHeader className="px-4 pt-4 pb-0 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FaWhatsapp className="text-success" />
          <p className="text-sm font-semibold">WhatsApp (Janet)</p>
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
              <dt className="text-default-400">Task</dt>
              <dd>{status.task ? `${status.task.lastStatus?.toLowerCase() ?? "?"}, started ${ago(status.task.startedAt)}` : "none"}</dd>
              <dt className="text-default-400">WhatsApp</dt>
              <dd>{h ? `${h.status}${h.connectedAt ? `, connected ${ago(h.connectedAt)}` : ""}` : "—"}</dd>
              {h?.lastDisconnectReason && h.status !== "open" && (
                <>
                  <dt className="text-default-400">Last disconnect</dt>
                  <dd className="break-words">{h.lastDisconnectReason}</dd>
                </>
              )}
              <dt className="text-default-400">Last message in / out</dt>
              <dd>
                {ago(h?.lastInboundAt)} / {ago(h?.lastOutboundAt)}
              </dd>
              <dt className="text-default-400">Waiting to send</dt>
              <dd>{pending.length ? `${pending.length} (oldest ${ago(pending[0].createdAt)})` : "none"}</dd>
            </dl>

            {verdict?.showQr && (
              <div className="rounded-lg border border-default-200 overflow-hidden">
                <iframe key={qrKey} src="/api/whatsapp/qr" title="WhatsApp QR" className="w-full h-[460px] bg-white" />
                <div className="flex justify-end p-1">
                  <Button size="sm" variant="light" onPress={() => setQrKey((k) => k + 1)}>
                    Reload QR
                  </Button>
                </div>
              </div>
            )}

            {failed.length > 0 && (
              <div>
                <p className="text-xs text-default-400 mb-1">Recently failed</p>
                <ul className="space-y-1">
                  {failed.map((m) => (
                    <li key={m.id} className="text-xs">
                      <span className="text-default-500">{ago(m.createdAt)}</span> · {m.kind ?? "message"} to {m.target === "PERSON" ? "a person" : "the group"}:{" "}
                      <span className="text-danger">{m.error ?? "failed"}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {!!status.errors?.length && <p className="text-xs text-danger">{status.errors.join(" · ")}</p>}

            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" variant="flat" startContent={<FaRedo size={10} />} isLoading={busy === "restart"} isDisabled={!status.canRestart || !!busy} onPress={() => void act("restart")}>
                Restart bot
              </Button>
              <Button size="sm" variant="flat" color="warning" startContent={<FaLink size={10} />} isLoading={busy === "relink"} isDisabled={!status.canRestart || !!busy} onPress={() => void act("relink")}>
                Link again (new QR)
              </Button>
              {!verdict?.showQr && status.task?.lastStatus === "RUNNING" && (
                <Button size="sm" variant="light" onPress={() => window.open("/api/whatsapp/qr", "_blank")}>
                  Open QR page
                </Button>
              )}
            </div>
            {!status.canRestart && <p className="text-xs text-default-400">Restart and re-link appear after the next deploy (the web app learns the bot&apos;s service name then).</p>}
          </>
        )}
      </CardBody>
    </Card>
  );
}
