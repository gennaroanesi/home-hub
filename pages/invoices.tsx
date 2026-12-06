"use client";

// /invoices (Home → Invoices; /finance/invoices redirects here) — household invoices, receipts and bills. They arrive by
// email (invoices@import.cristinegennaro.com → SES → invoice-processor) or
// are uploaded here (→ ingestInvoicePdf); Claude reads the fields, and the
// processor links the one transaction that paid it when exactly one
// matches. This page reviews and corrects them, and links payments by hand.
// Ported and trimmed from gennaroanesi.com's /finance/invoices.
// Each has an owner (household or a member) and can be private: another
// member's private invoices aren't listed (lib/finance/invoice-owner.ts).
// Each row lists its line items with their categories (the most expensive
// few when there are many, invoiceItemPreview). Select rows to mark them
// paid / unpaid at once (set_invoices_paid).

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@heroui/button";
import { Card, CardBody } from "@heroui/card";
import { Checkbox } from "@heroui/checkbox";
import { Chip } from "@heroui/chip";
import { Input } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import { Spinner, addToast } from "@heroui/react";
import { FaCheck, FaEnvelope, FaExternalLinkAlt, FaFileInvoiceDollar, FaFileUpload, FaLink, FaLock, FaSearch } from "react-icons/fa";
import { getCurrentUser } from "aws-amplify/auth";

import { FinanceShell } from "@/components/finance/finance-shell";
import { financeClient } from "@/components/finance/client";
import { EmptyState, Money } from "@/components/finance/ui";
import { useFinanceRefs } from "@/components/finance/use-finance-refs";
import { InvoiceDetailModal, fileUrl } from "@/components/finance/invoice-detail-modal";
import { listAllPages } from "@/lib/list-all";
import { callOp } from "@/lib/ops-client";
import { fmtDate } from "@/lib/finance/dates";
import { invoiceOwnerIds, invoiceOwnerLabel } from "@/lib/finance/invoice-owner";
import { useUrlState } from "@/components/use-url-state";
import {
  INVOICE_INBOX as INBOX,
  filterInvoices,
  invoiceCategories,
  invoiceIsPaid,
  invoiceItemPreview,
  invoiceTotals,
  invoiceYears,
  type InvoicePaidFilter as PaidFilter,
  type InvoiceStatusFilter as StatusFilter,
} from "@/lib/finance/invoice-screen";

/* eslint-disable @typescript-eslint/no-explicit-any */

function unwrap(data: unknown): any {
  let v = data;
  while (typeof v === "string") v = JSON.parse(v);
  return v;
}

export default function InvoicesPage() {
  const refs = useFinanceRefs();
  const [invoices, setInvoices] = useState<any[]>([]);
  const [linkedIds, setLinkedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  // Filters and the open invoice live in the URL (?status ?paid ?year ?q ?owner ?invoice).
  const [statusRaw, setStatusRaw] = useUrlState("status", "all");
  const status = statusRaw as StatusFilter;
  const setStatus = (v: StatusFilter) => setStatusRaw(v);
  const [paidRaw, setPaidRaw] = useUrlState("paid", "all");
  const paid = paidRaw as PaidFilter;
  const setPaid = (v: PaidFilter) => setPaidRaw(v);
  const [year, setYear] = useUrlState("year", "all");
  const [query, setQuery] = useUrlState("q");
  const [owner, setOwner] = useUrlState("owner", "all");
  const [username, setUsername] = useState<string | null>(null);
  const [openParam, setOpenId] = useUrlState("invoice");
  const openId: string | null = openParam || null;
  const [uploading, setUploading] = useState(false);
  // Bulk: the rows picked with their checkboxes.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [marking, setMarking] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [rows, links] = await Promise.all([
        listAllPages<any>(financeClient.models.homeInvoice),
        listAllPages<any>(financeClient.models.homeInvoiceLink),
      ]);
      setInvoices(rows);
      setLinkedIds(new Set(links.map((l) => l.invoiceId)));
    } catch (e) {
      addToast({ title: "Couldn't load invoices", description: e instanceof Error ? e.message : String(e), color: "danger" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    getCurrentUser()
      .then((u) => setUsername(u.username))
      .catch(() => setUsername(null));
  }, [load]);

  // Who's looking, as a household member: their private invoices show, others' don't.
  const viewerId = useMemo(() => refs.household.find((p: any) => p.cognitoUsername === username)?.id ?? null, [refs.household, username]);

  const years = useMemo(() => invoiceYears(invoices), [invoices]);
  const shown = useMemo(
    () => filterInvoices(invoices, linkedIds, { status, paid, year, query, viewer: viewerId, owner }),
    [invoices, linkedIds, status, paid, year, query, viewerId, owner],
  );
  const totals = useMemo(() => invoiceTotals(shown, linkedIds), [shown, linkedIds]);
  // Only what's on screen counts as picked (a filter change hides the rest).
  const picked = useMemo(() => shown.filter((i) => selected.has(i.id)), [shown, selected]);
  const allPicked = shown.length > 0 && picked.length === shown.length;
  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function markPicked(paidNow: boolean) {
    setMarking(true);
    try {
      const r = await callOp(financeClient, "set_invoices_paid", { invoiceIds: picked.map((i) => i.id), paid: paidNow });
      if ("error" in r) throw new Error(r.error);
      const n = r.result.changed.length;
      const linked = r.result.stillPaidByLink.length;
      addToast({
        title: `${n} invoice${n === 1 ? "" : "s"} marked ${paidNow ? "paid" : "unpaid"}`,
        description: linked ? `${linked} stay paid: they're linked to the payment that paid them.` : undefined,
        color: "success",
      });
      setSelected(new Set());
      await load();
    } catch (e) {
      addToast({ title: "Couldn't mark them", description: e instanceof Error ? e.message : String(e), color: "danger" });
    } finally {
      setMarking(false);
    }
  }

  async function upload(file: File) {
    if (file.type && file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      addToast({ title: "Only PDFs", color: "warning" });
      return;
    }
    setUploading(true);
    try {
      const presign = await fetch("/api/finance/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "invoice", sizeBytes: file.size }),
      });
      const p = await presign.json().catch(() => ({}));
      if (!presign.ok) throw new Error(p.error ?? `Upload URL failed (${presign.status})`);
      const put = await fetch(p.uploadUrl, { method: "PUT", headers: { "Content-Type": "application/pdf" }, body: file });
      if (!put.ok) throw new Error(`Upload failed (${put.status})`);
      const r = await financeClient.mutations.ingestInvoicePdf({ s3Key: p.s3Key, filename: file.name });
      if (r.errors?.length) throw new Error(r.errors[0].message);
      const out = unwrap(r.data) ?? {};
      if (!out.ok) {
        if (out.invoiceId) {
          addToast({ title: "Already have this invoice", color: "warning" });
          await load();
          setOpenId(out.invoiceId);
          return;
        }
        throw new Error(out.error ?? "Couldn't read the invoice");
      }
      addToast({ title: "Invoice added", description: out.linkedTransactionId ? "Matched to its payment." : undefined, color: "success" });
      await load();
      setOpenId(out.invoiceId);
    } catch (e) {
      addToast({ title: "Upload failed", description: e instanceof Error ? e.message : String(e), color: "danger" });
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  const open = invoices.find((i) => i.id === openId) ?? null;

  return (
    <FinanceShell
      title="Invoices"
      icon={<FaFileInvoiceDollar className="text-default-500" />}
      sync={false}
      subtitle={
        <span className="flex items-center gap-1">
          <FaEnvelope /> Forward invoices and receipts to <span className="font-mono">{INBOX}</span>; only our own addresses are processed.
        </span>
      }
      actions={
        <>
          <input ref={fileInput} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
          <Button size="sm" color="primary" startContent={uploading ? <Spinner size="sm" color="white" /> : <FaFileUpload />} isDisabled={uploading} onPress={() => fileInput.current?.click()}>
            {uploading ? "Reading…" : "Upload invoice"}
          </Button>
        </>
      }
    >
      {uploading && <p className="text-xs text-default-500 mb-3">Reading the PDF with Claude; this takes 20–40 seconds.</p>}

      <div className="flex flex-wrap items-end gap-2 mb-3">
        <Input size="sm" className="w-56" placeholder="Vendor, item, category, notes" startContent={<FaSearch className="text-default-400" />} value={query} onValueChange={setQuery} aria-label="Search" />
        <Select size="sm" className="w-40" aria-label="Status" selectedKeys={new Set([status])} onSelectionChange={(k) => setStatus((Array.from(k as Set<string>)[0] as StatusFilter) ?? "all")}>
          <SelectItem key="all">All statuses</SelectItem>
          <SelectItem key="review">Needs review</SelectItem>
          <SelectItem key="parsed">Reviewed</SelectItem>
        </Select>
        <Select size="sm" className="w-36" aria-label="Paid" selectedKeys={new Set([paid])} onSelectionChange={(k) => setPaid((Array.from(k as Set<string>)[0] as PaidFilter) ?? "all")}>
          <SelectItem key="all">Paid or not</SelectItem>
          <SelectItem key="unpaid">Unpaid</SelectItem>
          <SelectItem key="paid">Paid</SelectItem>
        </Select>
        <Select size="sm" className="w-40" aria-label="Whose" selectedKeys={new Set([owner])} onSelectionChange={(k) => setOwner((Array.from(k as Set<string>)[0] as string) ?? "all")}>
          {[<SelectItem key="all">Everyone&apos;s</SelectItem>, ...refs.household.map((p: any) => <SelectItem key={p.id}>{`${p.name} + household`}</SelectItem>)]}
        </Select>
        <Select size="sm" className="w-32" aria-label="Year" selectedKeys={new Set([year])} onSelectionChange={(k) => setYear((Array.from(k as Set<string>)[0] as string) ?? "all")}>
          {[<SelectItem key="all">All years</SelectItem>, ...years.map((y) => <SelectItem key={y}>{y}</SelectItem>)]}
        </Select>
      </div>

      {loading || refs.loading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : invoices.length === 0 ? (
        <EmptyState title="No invoices yet">
          Forward one to <span className="font-mono">{INBOX}</span> or upload a PDF.
        </EmptyState>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3 mb-4">
            <Card>
              <CardBody className="gap-0.5">
                <span className="text-xs text-default-500">{shown.length} invoice{shown.length === 1 ? "" : "s"}</span>
                <Money value={totals.sum} className="text-lg font-semibold" />
              </CardBody>
            </Card>
            <Card>
              <CardBody className="gap-0.5">
                <span className="text-xs text-default-500">Not paid yet</span>
                <Money value={totals.unpaid} className="text-lg font-semibold" />
              </CardBody>
            </Card>
            <Card>
              <CardBody className="gap-0.5">
                <span className="text-xs text-default-500">Need review</span>
                <span className={`text-lg font-semibold ${totals.review ? "text-warning-600" : ""}`}>{totals.review}</span>
              </CardBody>
            </Card>
          </div>

          {shown.length === 0 ? (
            <EmptyState title="Nothing matches these filters" />
          ) : (
            <Card>
              <CardBody className="p-0">
                <div className="flex flex-wrap items-center gap-3 px-4 py-2 border-b border-default-100 bg-default-50/60">
                  <Checkbox
                    size="sm"
                    isSelected={allPicked}
                    isIndeterminate={picked.length > 0 && !allPicked}
                    onValueChange={(v) => setSelected(v ? new Set(shown.map((i) => i.id)) : new Set())}
                    aria-label="Select all"
                  >
                    <span className="text-xs text-default-500">{picked.length ? `${picked.length} selected` : "Select all"}</span>
                  </Checkbox>
                  {picked.length > 0 && (
                    <div className="flex items-center gap-2">
                      <Button size="sm" color="success" variant="flat" startContent={<FaCheck />} isLoading={marking} onPress={() => markPicked(true)}>
                        Mark paid
                      </Button>
                      <Button size="sm" variant="flat" isDisabled={marking} onPress={() => markPicked(false)}>
                        Mark unpaid
                      </Button>
                      <Button size="sm" variant="light" isDisabled={marking} onPress={() => setSelected(new Set())}>
                        Clear
                      </Button>
                    </div>
                  )}
                </div>
                {shown.map((inv) => {
                  const isLinked = linkedIds.has(inv.id);
                  const isPaid = invoiceIsPaid(inv, linkedIds);
                  const preview = invoiceItemPreview(inv);
                  const cats = invoiceCategories(inv);
                  return (
                    <div
                      key={inv.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setOpenId(inv.id)}
                      onKeyDown={(e) => e.key === "Enter" && setOpenId(inv.id)}
                      className={`flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3 border-b border-default-100 last:border-0 hover:bg-default-50 cursor-pointer ${selected.has(inv.id) ? "bg-primary-50/50" : ""}`}
                    >
                      <div className="pt-0.5" onClick={(e) => e.stopPropagation()}>
                        <Checkbox size="sm" isSelected={selected.has(inv.id)} onValueChange={() => toggle(inv.id)} aria-label={`Select ${inv.vendor ?? "invoice"}`} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium truncate">{inv.vendor ?? "Unknown vendor"}</span>
                          {inv.invoiceNumber && <span className="text-xs text-default-400">#{inv.invoiceNumber}</span>}
                          {inv.parseStatus === "ERROR" && (
                            <Chip size="sm" color="danger" variant="flat">
                              couldn&apos;t read
                            </Chip>
                          )}
                          {inv.parseStatus === "NEEDS_REVIEW" && (
                            <Chip size="sm" color="warning" variant="flat">
                              needs review
                            </Chip>
                          )}
                          {preview.items.length === 0 &&
                            cats.map((c) => (
                              <Chip key={c} size="sm" variant="flat">
                                {c}
                              </Chip>
                            ))}
                          {invoiceOwnerIds(inv).length > 0 && (
                            <Chip size="sm" variant="bordered" startContent={inv.private ? <FaLock className="ml-1" size={9} /> : undefined}>
                              {invoiceOwnerLabel(inv, refs.household)}
                              {inv.private ? " · private" : ""}
                            </Chip>
                          )}
                        </div>
                        <div className="text-xs text-default-400 flex flex-wrap gap-x-2">
                          <span>{inv.issueDate ? fmtDate(inv.issueDate, { month: "short", day: "numeric", year: "numeric" }) : "no date"}</span>
                          {inv.dueDate && <span>due {fmtDate(inv.dueDate, { month: "short", day: "numeric", year: "numeric" })}</span>}
                          <span>{inv.source === "EMAIL" ? `emailed by ${inv.emailFrom ?? "?"}` : "uploaded"}</span>
                          {inv.parseStatus !== "PARSED" && inv.parseError && <span className="text-warning-600">{inv.parseError}</span>}
                        </div>
                        {preview.items.length > 0 && (
                          <ul className="mt-1 text-xs text-default-600 flex flex-col gap-0.5 max-w-2xl">
                            {preview.items.map((it, k) => (
                              <li key={k} className="flex items-baseline gap-2">
                                <span className="truncate">
                                  {it.qty != null && it.qty !== 1 ? `${it.qty} × ` : ""}
                                  {it.description}
                                </span>
                                {it.category && <span className="text-[11px] text-default-400 whitespace-nowrap">{it.category}</span>}
                                <span className="ml-auto tabular-nums text-default-500">{it.amount != null && <Money value={it.amount} />}</span>
                              </li>
                            ))}
                            {preview.more > 0 && <li className="text-default-400">… and {preview.more} more</li>}
                          </ul>
                        )}
                      </div>
                      <div className="flex items-center gap-3 shrink-0 pt-0.5" onClick={(e) => e.stopPropagation()}>
                        {isPaid ? (
                          <Chip size="sm" color="success" variant="flat" startContent={isLinked ? <FaLink className="ml-1" /> : undefined}>
                            {isLinked ? "paid · linked" : "paid"}
                          </Chip>
                        ) : (
                          <Chip size="sm" variant="flat">
                            unpaid
                          </Chip>
                        )}
                        <a href={fileUrl(inv.s3KeyPdf)} target="_blank" rel="noreferrer" className="text-xs text-primary flex items-center gap-1" aria-label="Open PDF">
                          PDF <FaExternalLinkAlt />
                        </a>
                        {inv.s3KeyOriginal && (
                          <a href={`${fileUrl(inv.s3KeyOriginal)}&download=1`} className="text-xs text-primary" aria-label="Download original email">
                            .eml
                          </a>
                        )}
                        <span className="w-24 text-right font-medium">
                          {inv.total == null ? <span className="text-default-400">—</span> : <Money value={inv.total} />}
                          {inv.currency && inv.currency !== "USD" && <span className="text-xs text-default-400"> {inv.currency}</span>}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </CardBody>
            </Card>
          )}
        </>
      )}

      <InvoiceDetailModal invoice={open} categories={refs.categories} groups={refs.groups} accounts={refs.accounts} people={refs.household} viewerId={viewerId} onClose={() => setOpenId(null)} onChanged={load} />
    </FinanceShell>
  );
}
