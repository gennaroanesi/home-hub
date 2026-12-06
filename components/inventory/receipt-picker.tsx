// The purchase receipt of an inventory item: picks one of the invoices
// (/invoices) the viewer may see, and opens its PDF. Saved as the
// item's invoiceId through manage_inventory_item.

import React, { useEffect, useMemo, useState } from "react";
import { getCurrentUser } from "aws-amplify/auth";
import { FaExternalLinkAlt } from "react-icons/fa";

import type { Schema } from "@/amplify/data/resource";
import { financeClient as client } from "@/components/finance/client";
import { SearchSelect } from "@/components/search-select";
import { fileUrl } from "@/components/finance/invoice-detail-modal";
import { invoiceVisibleTo } from "@/lib/finance/invoice-owner";
import { receiptItemsText, receiptLabel, receiptOptions } from "@/lib/inventory-receipts";
import { listAllPages } from "@/lib/list-all";

// Invoices are home-users only: read them signed in (the finance client), not with the default IAM auth.

type Invoice = Schema["homeInvoice"]["type"];

export function ReceiptPicker({ value, onChange, vendor }: { value: string; onChange: (id: string) => void; vendor?: string | null }) {
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const [{ username }, people, rows] = await Promise.all([
        getCurrentUser(),
        listAllPages<Schema["homePerson"]["type"]>(client.models.homePerson),
        listAllPages<Invoice>(client.models.homeInvoice),
      ]);
      const me = people.find((p) => p.cognitoUsername === username)?.id ?? null;
      if (live) setInvoices(rows.filter((i) => invoiceVisibleTo(i, me)));
    })().catch((e) => {
      if (!live) return;
      setError(e instanceof Error ? e.message : (e?.errors?.[0]?.message ?? "Couldn't load invoices"));
      setInvoices([]);
    });
    return () => {
      live = false;
    };
  }, []);

  const options = useMemo(() => receiptOptions(invoices ?? [], vendor), [invoices, vendor]);
  const picked = invoices?.find((i) => i.id === value) ?? null;

  return (
    <div className="flex flex-col gap-1">
      <SearchSelect
        label="Receipt"
        placeholder="Search invoices by store, item, number or date"
        isLoading={invoices === null}
        value={value}
        onChange={onChange}
        options={options}
        emptyContent={error ? `Couldn't load invoices: ${error}` : "No invoices match. Upload one on Home → Invoices."}
      />
      {picked && (
        <div className="flex gap-3 text-xs px-1">
          <a href={fileUrl(picked.s3KeyPdf)} target="_blank" rel="noreferrer" className="text-primary flex items-center gap-1">
            Open receipt <FaExternalLinkAlt className="text-[10px]" />
          </a>
          <a href={`/invoices?invoice=${picked.id}`} className="text-primary">
            {receiptLabel(picked)}
          </a>
          {receiptItemsText(picked) && <span className="text-default-400 truncate">{receiptItemsText(picked)}</span>}
        </div>
      )}
    </div>
  );
}
