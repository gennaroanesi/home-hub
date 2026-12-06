"use client";

// Invoice detail for /invoices: edit the extracted fields and items,
// mark reviewed, see / unlink the transactions that paid it, find a payment
// (exact auto-match rule plus a looser ±30 days / 5% list), and delete.
// Whose it is and whether it's private: lib/finance/invoice-owner.ts.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@heroui/button";
import { Chip } from "@heroui/chip";
import { Input, Textarea } from "@heroui/input";
import { Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "@heroui/modal";
import { Switch } from "@heroui/switch";
import { Spinner, addToast } from "@heroui/react";
import { FaExternalLinkAlt, FaLink, FaPlus, FaSearch, FaTrash, FaUnlink } from "react-icons/fa";

import { financeClient } from "@/components/finance/client";
import { callOp } from "@/lib/ops-client";
import { Money } from "@/components/finance/ui";
import { FreeCombobox } from "@/components/free-combobox";
import { PeoplePicker } from "@/components/people-picker";
import { invoiceOwnerError } from "@/lib/finance/invoice-owner";
import { listAllPages } from "@/lib/list-all";
import { listTransactions } from "@/lib/finance/data";
import { fmtDate } from "@/lib/finance/dates";
import { SearchSelect } from "@/components/search-select";
import { ShareLinkButton } from "@/components/share-link";
import {
  invoiceAnchor,
  invoiceForm,
  invoiceNum,
  invoiceSaveInput,
  paymentCandidates,
  paymentSearchRange,
  type InvoiceForm,
  type InvoiceItemDraft,
  EMPTY_INVOICE_ITEM,
  invoiceItemsSum,
} from "@/lib/finance/invoice-screen";
import { NotesField } from "@/components/notes-field";

/* eslint-disable @typescript-eslint/no-explicit-any */

export const fileUrl = (key: string) => `/api/finance/file?key=${encodeURIComponent(key)}`;


type Linked = { link: any; tx: any | null };

export function InvoiceDetailModal({
  invoice,
  categories,
  groups,
  accounts,
  people,
  viewerId,
  onClose,
  onChanged,
}: {
  invoice: any | null;
  categories: string[];
  groups: any[];
  accounts: any[];
  /** Household members, for "Whose". */
  people: any[];
  /** The signed-in member: only an owner can keep an invoice private. */
  viewerId: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [form, setForm] = useState<InvoiceForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [links, setLinks] = useState<Linked[]>([]);
  const [linksLoading, setLinksLoading] = useState(false);
  const [candidates, setCandidates] = useState<{ exact: any[]; loose: any[] } | null>(null);
  const [searching, setSearching] = useState(false);
  // Inventory items this is the receipt for (linked from the item's form).
  const [things, setThings] = useState<{ id: string; name: string }[]>([]);

  const accountName = useMemo(() => new Map(accounts.map((a) => [a.id, a.name as string])), [accounts]);

  const loadLinks = useCallback(async (invoiceId: string) => {
    setLinksLoading(true);
    try {
      const rows = await listAllPages<any>(financeClient.models.homeInvoiceLink, { filter: { invoiceId: { eq: invoiceId } } });
      const withTx = await Promise.all(
        rows.map(async (link) => {
          const { data } = await financeClient.models.homeFinanceTransaction.get({ id: link.transactionId });
          return { link, tx: data ?? null };
        }),
      );
      setLinks(withTx);
    } finally {
      setLinksLoading(false);
    }
  }, []);

  useEffect(() => {
    setCandidates(null);
    setLinks([]);
    if (!invoice) {
      setForm(null);
      return;
    }
    setForm(invoiceForm(invoice));
    setThings([]);
    callOp(financeClient, "list_invoices", { invoiceId: invoice.id, limit: 1 })
      .then((r) => !("error" in r) && setThings(r.result.invoices[0]?.inventoryItems ?? []))
      .catch(() => {});
    loadLinks(invoice.id).catch((e) => addToast({ title: "Couldn't load linked transactions", description: String(e), color: "danger" }));
    // Only when a different invoice opens: a reload after saving or linking
    // must not wipe edits in progress.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice?.id, loadLinks]);

  if (!invoice || !form) return null;
  const set = <K extends keyof InvoiceForm>(k: K, v: InvoiceForm[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const total = invoiceNum(form.total);
  const anchor = invoiceAnchor(form);

  async function save(reviewed = false) {
    if (!form) return;
    const ownerErr = invoiceOwnerError(form.ownerPersonIds, form.private);
    if (ownerErr || (form.private && !form.ownerPersonIds.includes(viewerId ?? ""))) {
      addToast({ title: ownerErr ?? "Only an owner can keep it private", description: ownerErr ? undefined : "Add yourself as an owner, or turn Private off.", color: "warning" });
      return false;
    }
    setSaving(true);
    try {
      const r = await callOp(financeClient, "save_invoice", invoiceSaveInput(invoice.id, form, reviewed) as any);
      if ("error" in r) throw new Error(r.error);
      addToast({ title: "Invoice saved", color: "success" });
      onChanged();
      return true;
    } catch (e) {
      addToast({ title: "Couldn't save", description: e instanceof Error ? e.message : String(e), color: "danger" });
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function findPayment() {
    if (!anchor || total == null) {
      addToast({ title: "Needs a date and a total", description: "Fill in the issue or due date and the total first.", color: "warning" });
      return;
    }
    setSearching(true);
    try {
      const txs = await listTransactions(financeClient, paymentSearchRange(anchor));
      setCandidates(paymentCandidates(txs, anchor, total, new Set(links.map((l) => l.link.transactionId))));
    } catch (e) {
      addToast({ title: "Couldn't search transactions", description: e instanceof Error ? e.message : String(e), color: "danger" });
    } finally {
      setSearching(false);
    }
  }

  async function link(tx: any) {
    const r = await callOp(financeClient, "link_invoice_payment", { invoiceId: invoice.id, transactionId: tx.id, ...(total ? { amount: total } : {}) });
    if ("error" in r) return addToast({ title: "Couldn't link", description: r.error, color: "danger" });
    set("paid", true);
    setCandidates((c) => (c ? { exact: c.exact.filter((t) => t.id !== tx.id), loose: c.loose.filter((t) => t.id !== tx.id) } : c));
    await loadLinks(invoice.id);
    onChanged();
  }

  async function unlink(l: Linked) {
    const r = await callOp(financeClient, "link_invoice_payment", { invoiceId: invoice.id, transactionId: l.link.transactionId, unlink: true });
    if ("error" in r) return addToast({ title: "Couldn't unlink", description: r.error, color: "danger" });
    await loadLinks(invoice.id);
    onChanged();
  }

  async function remove() {
    if (!confirm(`Delete the invoice from ${invoice.vendor ?? "this vendor"}${links.length ? ` and its ${links.length} payment link(s)` : ""}?\n\nThe PDF stays stored in S3.`)) return;
    const r = await callOp(financeClient, "delete_invoice", { invoiceId: invoice.id });
    if ("error" in r) return addToast({ title: "Couldn't delete", description: r.error, color: "danger" });
    addToast({ title: "Invoice deleted", color: "success" });
    onChanged();
    onClose();
  }

  const setItem = (i: number, patch: Partial<InvoiceItemDraft>) => set("items", form.items.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  const itemsSum = invoiceItemsSum(form.items);

  const txRow = (t: any, action: React.ReactNode) => (
    <div key={t.id} className="flex items-center justify-between gap-2 text-sm py-1">
      <span className="min-w-0">
        <span className="block truncate">{t.description ?? "(no description)"}</span>
        <span className="text-xs text-default-400">
          {fmtDate(t.date, { month: "short", day: "numeric", year: "numeric" })} · {accountName.get(t.accountId) ?? "account"}
        </span>
      </span>
      <span className="flex items-center gap-2 shrink-0">
        <Money value={t.amount} />
        {action}
      </span>
    </div>
  );

  return (
    <Modal isOpen={!!invoice} onClose={onClose} size="3xl" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader className="flex flex-wrap items-center gap-2">
          <span>{invoice.vendor ?? "Invoice"}</span>
          <ShareLinkButton path={`/invoices?invoice=${invoice.id}`} title={invoice.vendor ?? "Invoice"} />
          {invoice.parseStatus !== "PARSED" && (
            <Chip size="sm" color={invoice.parseStatus === "ERROR" ? "danger" : "warning"} variant="flat">
              {invoice.parseStatus === "ERROR" ? "Couldn't read" : "Needs review"}
            </Chip>
          )}
          <a href={fileUrl(invoice.s3KeyPdf)} target="_blank" rel="noreferrer" className="text-sm text-primary flex items-center gap-1 font-normal">
            PDF <FaExternalLinkAlt className="text-xs" />
          </a>
          {invoice.s3KeyOriginal && (
            <a href={`${fileUrl(invoice.s3KeyOriginal)}&download=1`} className="text-sm text-primary font-normal">
              Original email
            </a>
          )}
        </ModalHeader>
        <ModalBody className="gap-4">
          {invoice.parseError && <p className="text-sm text-warning-600">{invoice.parseError}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input size="sm" label="Vendor" value={form.vendor} onValueChange={(v) => set("vendor", v)} />
            <Input size="sm" label="Invoice number" value={form.invoiceNumber} onValueChange={(v) => set("invoiceNumber", v)} />
            <Input size="sm" type="date" label="Issue date" value={form.issueDate} onValueChange={(v) => set("issueDate", v)} />
            <Input size="sm" type="date" label="Due date" value={form.dueDate} onValueChange={(v) => set("dueDate", v)} />
            <Input size="sm" label="Subtotal" inputMode="decimal" value={form.subtotal} onValueChange={(v) => set("subtotal", v)} />
            <Input size="sm" label="Tax" inputMode="decimal" value={form.tax} onValueChange={(v) => set("tax", v)} />
            <Input size="sm" label="Total" inputMode="decimal" value={form.total} onValueChange={(v) => set("total", v)} />
            <Input size="sm" label="Currency" value={form.currency} onValueChange={(v) => set("currency", v)} />
            <SearchSelect
              size="sm"
              label="Spend group"
              placeholder="None"
              value={form.spendGroupId ?? ""}
              onChange={(v) => set("spendGroupId", v)}
              options={groups.map((g) => ({ key: g.id, label: g.name }))}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
            <PeoplePicker
              size="sm"
              label="Whose"
              people={people}
              selectedIds={form.ownerPersonIds}
              onChange={(ids) => setForm((f) => (f ? { ...f, ownerPersonIds: ids, private: ids.length ? f.private : false } : f))}
              placeholder="Household"
            />
            <Switch
              size="sm"
              isSelected={form.private}
              isDisabled={!viewerId}
              // Turning it on with no owner makes it yours: a private invoice needs one.
              onValueChange={(v) => setForm((f) => (f ? { ...f, private: v, ownerPersonIds: v && !f.ownerPersonIds.length && viewerId ? [viewerId] : f.ownerPersonIds } : f))}
            >
              Private <span className="text-xs text-default-400">(only its owners see it)</span>
            </Switch>
          </div>
          <div className="flex items-center gap-3">
            <Switch size="sm" isSelected={form.paid} onValueChange={(v) => set("paid", v)}>
              Paid
            </Switch>
            {form.spendGroupId && (
              <Button size="sm" variant="light" onPress={() => set("spendGroupId", "")}>
                Clear group
              </Button>
            )}
          </div>
          <NotesField value={form.notes} onChange={(v) => set("notes", v)} minRows={2} />

          {/* Items */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-sm font-semibold">Items</span>
              <Button size="sm" variant="light" startContent={<FaPlus />} onPress={() =>
                  // The first line starts as the whole invoice, so a receipt without itemization gets a category in one step.
                  set("items", [...form.items, form.items.length ? { ...EMPTY_INVOICE_ITEM } : { ...EMPTY_INVOICE_ITEM, description: form.vendor, amount: form.total }])
                }
              >
                Add item
              </Button>
            </div>
            {form.items.length === 0 ? (
              <p className="text-xs text-default-500">No itemization. Add an item to give it a category.</p>
            ) : (
              <div className="flex flex-col gap-1">
                <div className="grid grid-cols-[1fr_4rem_6rem_6rem_2rem] gap-1 text-[11px] text-default-400 px-1">
                  <span>Item · category</span>
                  <span>Qty</span>
                  <span>Unit price</span>
                  <span>Amount</span>
                </div>
                {form.items.map((it, i) => (
                  <div key={i} className="flex flex-col gap-1 pb-1 border-b border-default-100 last:border-0">
                    <div className="grid grid-cols-[1fr_4rem_6rem_6rem_2rem] gap-1 items-center">
                      <Input size="sm" aria-label="Description" value={it.description} onValueChange={(v) => setItem(i, { description: v })} />
                      <Input size="sm" aria-label="Qty" value={it.qty} onValueChange={(v) => setItem(i, { qty: v })} />
                      <Input size="sm" aria-label="Unit price" value={it.unitPrice} onValueChange={(v) => setItem(i, { unitPrice: v })} />
                      <Input size="sm" aria-label="Amount" value={it.amount} onValueChange={(v) => setItem(i, { amount: v })} />
                      <Button size="sm" isIconOnly variant="light" aria-label="Remove item" onPress={() => set("items", form.items.filter((_, j) => j !== i))}>
                        <FaTrash className="text-default-400" />
                      </Button>
                    </div>
                    <div className="grid grid-cols-[1fr_2rem] gap-1">
                      <FreeCombobox placeholder="Category" value={it.category} onValueChange={(v) => setItem(i, { category: v })} options={categories} />
                    </div>
                  </div>
                ))}
                <p className="text-xs text-default-500 text-right">
                  Items add up to <Money value={itemsSum} />
                  {total != null && Math.abs(itemsSum - total) >= 0.01 ? ` (total is ${total.toFixed(2)})` : ""}
                </p>
              </div>
            )}
          </div>

          {/* Payments */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-sm font-semibold">Paid with</span>
              <Button size="sm" variant="flat" startContent={searching ? <Spinner size="sm" /> : <FaSearch />} isDisabled={searching} onPress={findPayment}>
                Find payment
              </Button>
            </div>
            {linksLoading ? (
              <Spinner size="sm" />
            ) : links.length === 0 ? (
              <p className="text-xs text-default-500">Not linked to a transaction.</p>
            ) : (
              links.map((l) =>
                l.tx ? (
                  txRow(
                    l.tx,
                    <Button size="sm" isIconOnly variant="light" aria-label="Unlink" onPress={() => unlink(l)}>
                      <FaUnlink />
                    </Button>,
                  )
                ) : (
                  <div key={l.link.id} className="flex justify-between text-sm text-default-500">
                    <span>Transaction no longer exists</span>
                    <Button size="sm" variant="light" onPress={() => unlink(l)}>
                      Remove link
                    </Button>
                  </div>
                ),
              )
            )}
            {candidates && (
              <div className="mt-2 rounded-medium border border-default-200 p-2">
                {candidates.exact.length + candidates.loose.length === 0 ? (
                  <p className="text-xs text-default-500">No transaction within 30 days of {fmtDate(anchor)} and 5% of the total.</p>
                ) : (
                  <>
                    {candidates.exact.length > 0 && <p className="text-xs font-medium text-success-600">Exact match (amount, within −2/+10 days)</p>}
                    {candidates.exact.map((t) =>
                      txRow(
                        t,
                        <Button size="sm" variant="flat" color="success" startContent={<FaLink />} onPress={() => link(t)}>
                          Link
                        </Button>,
                      ),
                    )}
                    {candidates.loose.length > 0 && <p className="text-xs font-medium text-default-500 mt-1">Close (±30 days, within 5%)</p>}
                    {candidates.loose.slice(0, 15).map((t) =>
                      txRow(
                        t,
                        <Button size="sm" variant="flat" startContent={<FaLink />} onPress={() => link(t)}>
                          Link
                        </Button>,
                      ),
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          {things.length > 0 && (
            <div>
              <span className="text-sm font-semibold">Receipt for</span>
              <div className="flex flex-wrap gap-1 mt-1">
                {things.map((t) => (
                  <Chip key={t.id} as="a" href={`/inventory?item=${t.id}`} size="sm" variant="flat" className="cursor-pointer">
                    {t.name}
                  </Chip>
                ))}
              </div>
            </div>
          )}
          <p className="text-xs text-default-400">
            {invoice.source === "EMAIL" ? `Emailed by ${invoice.emailFrom ?? "?"}${invoice.emailSubject ? ` · “${invoice.emailSubject}”` : ""}` : "Uploaded"}
            {invoice.receivedAt ? ` · ${fmtDate(invoice.receivedAt.slice(0, 10), { month: "short", day: "numeric", year: "numeric" })}` : ""}
          </p>
        </ModalBody>
        <ModalFooter className="justify-between">
          <Button color="danger" variant="light" startContent={<FaTrash />} onPress={remove}>
            Delete
          </Button>
          <div className="flex gap-2">
            {invoice.parseStatus !== "PARSED" && (
              <Button variant="flat" isDisabled={saving} onPress={() => save(true)}>
                Save &amp; mark reviewed
              </Button>
            )}
            <Button color="primary" isLoading={saving} onPress={() => save()}>
              Save
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
