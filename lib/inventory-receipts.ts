// Picking an inventory item's purchase receipt (homeInventoryItem.invoiceId
// → homeInvoice). Shared by the web item form (components/inventory/
// receipt-picker.tsx) and the phone's (mobile/components/inventory/
// ItemFormModal.tsx). Pure.

import { invoiceItemPreview, invoiceLineItems } from "./finance/invoice-screen";

/* eslint-disable @typescript-eslint/no-explicit-any */

type InvoiceLike = {
  id: string;
  vendor?: string | null;
  invoiceNumber?: string | null;
  issueDate?: string | null;
  receivedAt?: string | null;
  total?: number | null;
  items?: unknown;
  category?: string | null;
};

/** The items line under an option: the priciest few, "… and N more". */
export function receiptItemsText(i: InvoiceLike): string {
  const { items, more } = invoiceItemPreview(i);
  return [...items.map((it) => it.description), ...(more ? [`… and ${more} more`] : [])].join(", ");
}

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** The day it's from: issue date, else when it arrived. */
export const receiptDate = (i: InvoiceLike): string => i.issueDate ?? i.receivedAt?.slice(0, 10) ?? "";

/** "Best Buy · 2026-11-02 · $1,299.00". */
export function receiptLabel(i: InvoiceLike): string {
  return [i.vendor || "Invoice", receiptDate(i), i.total != null ? usd(i.total) : null].filter(Boolean).join(" · ");
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Picker options: invoices from the item's store first, then newest first.
 * `description` lists its items; `keywords` (every item and category) is
 * searched too, so typing "R6" finds the receipt the camera is on.
 */
export function receiptOptions(
  invoices: InvoiceLike[],
  vendor?: string | null,
): { key: string; label: string; detail?: string; description?: string; keywords?: string }[] {
  const v = norm(vendor);
  const fromStore = (i: InvoiceLike) => !!v && !!norm(i.vendor) && (norm(i.vendor).includes(v) || v.includes(norm(i.vendor)));
  return [...invoices]
    .sort((a, b) => Number(fromStore(b)) - Number(fromStore(a)) || receiptDate(b).localeCompare(receiptDate(a)))
    .map((i) => {
      const items = receiptItemsText(i);
      const keywords = invoiceLineItems(i)
        .map((it) => `${it.description} ${it.category ?? ""}`)
        .join(" ")
        .trim();
      return {
        key: i.id,
        label: receiptLabel(i),
        ...(i.invoiceNumber ? { detail: `#${i.invoiceNumber}` } : {}),
        ...(items ? { description: items } : {}),
        ...(keywords ? { keywords } : {}),
      };
    });
}
