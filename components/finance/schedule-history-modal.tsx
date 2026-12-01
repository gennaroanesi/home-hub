"use client";

// A scheduled transaction's payment history (Scheduled page, ?schedule=id):
// every transaction linked to it (recurringId), how much and how often it
// really came, and Unlink for a wrong match (update_finance_transaction
// unlinkSchedule, which also drops the bank-estimated loan payment).

import React, { useEffect, useMemo, useState } from "react";
import NextLink from "next/link";
import { Button } from "@heroui/button";
import { Chip } from "@heroui/chip";
import { Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "@heroui/modal";
import { addToast, Spinner } from "@heroui/react";

import { financeClient } from "@/components/finance/client";
import { Money } from "@/components/finance/ui";
import { ShareLinkButton } from "@/components/share-link";
import { scheduleTransactions } from "@/lib/finance/data";
import { scheduleHistory } from "@/lib/finance/schedule-history";
import { CADENCE_LABELS, fmtDate, type Cadence } from "@/lib/finance/dates";
import { callOp } from "@/lib/ops-client";

/* eslint-disable @typescript-eslint/no-explicit-any */

export function ScheduleHistoryModal({
  schedule,
  accountName,
  onClose,
  onChanged,
}: {
  schedule: any | null;
  accountName: (id: string) => string;
  onClose: () => void;
  /** A payment was unlinked: the page's "last paid" may change. */
  onChanged: () => void;
}) {
  const [txs, setTxs] = useState<any[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!schedule) return;
    let live = true;
    setTxs(null);
    scheduleTransactions(financeClient, schedule.id)
      .then((rows) => live && setTxs(rows))
      .catch((e) => {
        if (!live) return;
        setTxs([]);
        addToast({ title: "Couldn't load the payments", description: e instanceof Error ? e.message : String(e), color: "danger" });
      });
    return () => {
      live = false;
    };
  }, [schedule]);

  const h = useMemo(() => (txs ? scheduleHistory(txs, schedule?.amount) : null), [txs, schedule]);

  async function unlink(t: any) {
    if (!confirm(`Unlink ${fmtDate(t.date, { month: "short", day: "numeric", year: "numeric" })} (${t.description ?? "transaction"}) from “${schedule.description}”? Its category stays; the due date doesn't move back.`)) return;
    setBusy(t.id);
    try {
      const r = await callOp(financeClient, "update_finance_transaction", { transactionId: t.id, unlinkSchedule: true });
      if ("error" in r) throw new Error(r.error);
      setTxs((rows) => (rows ?? []).filter((x) => x.id !== t.id));
      addToast({ title: "Unlinked", description: r.result.loanPaymentsRemoved ? "Its estimated loan payment was removed too." : undefined, color: "success" });
      onChanged();
    } catch (e) {
      addToast({ title: "Couldn't unlink it", description: e instanceof Error ? e.message : String(e), color: "danger" });
    } finally {
      setBusy(null);
    }
  }

  const fmtDay = (iso: string) => fmtDate(iso, { month: "short", day: "numeric", year: "numeric" });

  return (
    <Modal isOpen={!!schedule} onClose={onClose} size="2xl" scrollBehavior="inside">
      <ModalContent>
        {schedule && (
          <>
            <ModalHeader className="flex items-center gap-2">
              <span className="flex-1 min-w-0 truncate">Payments: {schedule.description}</span>
              <ShareLinkButton path={`/finance/scheduled?schedule=${schedule.id}`} title={schedule.description} />
            </ModalHeader>
            <ModalBody>
              {!h ? (
                <div className="flex justify-center py-8">
                  <Spinner />
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                    <div>
                      <div className="text-xs text-default-500">Payments</div>
                      <div className="font-semibold">{h.count}</div>
                    </div>
                    <div>
                      <div className="text-xs text-default-500">Total</div>
                      <Money value={h.total} sign className="font-semibold" />
                    </div>
                    <div>
                      <div className="text-xs text-default-500">Average</div>
                      {h.average != null ? <Money value={h.average} sign className="font-semibold" /> : <span>—</span>}
                      <div className="text-xs text-default-400">
                        scheduled <Money value={schedule.amount} sign />
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-default-500">Comes every</div>
                      <div className="font-semibold">{h.typicalGapDays != null ? `${h.typicalGapDays} days` : "—"}</div>
                      <div className="text-xs text-default-400">scheduled {CADENCE_LABELS[(schedule.cadence ?? "MONTHLY") as Cadence].toLowerCase()}</div>
                    </div>
                  </div>
                  {h.first && (
                    <p className="text-xs text-default-500">
                      {fmtDay(h.first)} – {fmtDay(h.last!)}. Only what was synced or imported shows here.
                    </p>
                  )}
                  {h.count === 0 && !h.pending.length ? (
                    <p className="text-sm text-default-500 py-4">Nothing linked yet. The sync links a posted transaction matching “{schedule.matchPattern || schedule.description}”, or use Find matches on the row.</p>
                  ) : (
                    <div className="divide-y divide-default-100 border border-default-100 rounded-lg">
                      {[...h.pending.map((t) => ({ ...t, diff: 0, gapDays: null, _pending: true })), ...h.rows].map((t: any) => (
                        <div key={t.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                          <div className="w-24 shrink-0 tabular-nums">{fmtDay(t.date)}</div>
                          <div className="min-w-0 flex-1">
                            <NextLink href={`/finance/transactions?tx=${t.id}`} className="truncate block hover:text-primary">
                              {t.description ?? "—"}
                            </NextLink>
                            <div className="text-xs text-default-400 truncate">
                              {accountName(t.accountId)}
                              {t.gapDays != null ? ` · ${t.gapDays} days after the one before` : ""}
                            </div>
                          </div>
                          {t._pending && (
                            <Chip size="sm" variant="flat" color="warning">
                              pending
                            </Chip>
                          )}
                          <div className="text-right">
                            <Money value={t.amount} sign className="font-medium" />
                            {t.diff !== 0 && (
                              <div className="text-xs text-warning-600">
                                <Money value={t.diff} sign /> vs scheduled
                              </div>
                            )}
                          </div>
                          <Button size="sm" variant="light" color="danger" isDisabled={busy === t.id} onPress={() => unlink(t)}>
                            Unlink
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </ModalBody>
            <ModalFooter>
              <Button as={NextLink} href={`/finance/transactions?schedule=${schedule.id}`} size="sm" variant="flat">
                Open in Transactions
              </Button>
              <Button size="sm" onPress={onClose}>
                Close
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
