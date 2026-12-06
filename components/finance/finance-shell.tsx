"use client";

// Frame for every /finance page: auth gate, title and a "Sync now"
// button (syncFinance mutation → finance-sync Lambda, which runs in the
// background; waitForSync watches the sync log for the result). Pages
// pass `onSynced` to reload after a sync. The sidebar has one entry per
// group of finance pages; the group's pages are the tabs under the title
// (config/finance-nav.ts).

import React, { useEffect, useState } from "react";
import NextLink from "next/link";
import { useRouter } from "next/router";
import { getCurrentUser } from "aws-amplify/auth";
import { Button } from "@heroui/button";
import { addToast } from "@heroui/react";
import { FaSyncAlt, FaWallet } from "react-icons/fa";

import DefaultLayout from "@/layouts/default";
import { financeClient } from "@/components/finance/client";
import { syncLogsSince, waitForSync } from "@/lib/finance/sync-result";
import { loginHref } from "@/lib/login-redirect";
import { financeGroupFor, financePageActive } from "@/config/finance-nav";
import { HideAmountsButton, useHideAmounts } from "@/components/finance/hide-amounts";

/**
 * Sync now (every linked account, or just `accountId`) and toast the outcome
 * once the background run finishes. True when it succeeded.
 */
export async function runFinanceSync(accountId?: string): Promise<boolean> {
  try {
    const r = await financeClient.mutations.syncFinance(accountId ? { accountId } : {});
    const out = await waitForSync(r.data, r.errors?.[0]?.message, syncLogsSince(financeClient));
    addToast({ title: out.title, description: out.detail, color: out.ok ? "success" : "danger" });
    return out.ok;
  } catch (e) {
    addToast({ title: "Sync failed", description: e instanceof Error ? e.message : String(e), color: "danger" });
    return false;
  }
}

export function FinanceShell({
  title,
  subtitle,
  actions,
  onSynced,
  icon,
  sync = true,
  children,
}: {
  title: string;
  /** The title's icon (default the wallet); pages outside Finance (Invoices) pass their own. */
  icon?: React.ReactNode;
  /** Show "Sync now" (default); off for pages that don't read synced accounts. */
  sync?: boolean;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  onSynced?: () => void;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const group = financeGroupFor(router.pathname);
  // Redraw the content when amounts are shown / hidden, so text formatted outside <Money> follows.
  const hideAmounts = useHideAmounts();

  useEffect(() => {
    getCurrentUser()
      .then(() => setReady(true))
      .catch(() => router.push(loginHref()));
  }, [router]);

  async function syncNow() {
    setSyncing(true);
    try {
      if (await runFinanceSync()) onSynced?.();
    } finally {
      setSyncing(false);
    }
  }

  return (
    <DefaultLayout>
      <div className="max-w-7xl mx-auto px-4 py-6">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold flex items-center gap-2">
              {icon ?? <FaWallet className="text-default-500" />}
              {title}
            </h1>
            {subtitle && <div className="text-xs text-default-500 mt-0.5">{subtitle}</div>}
          </div>
          <div className="flex items-center gap-2">
            <HideAmountsButton />
            {actions}
            {sync && (
              <Button size="sm" variant="flat" startContent={<FaSyncAlt className={syncing ? "animate-spin" : ""} />} isDisabled={syncing} onPress={syncNow}>
                Sync now
              </Button>
            )}
          </div>
        </div>
        {group && group.pages.length > 1 && (
          <nav className="flex gap-1 overflow-x-auto -mt-2 mb-5 border-b border-default-200" aria-label={group.name}>
            {group.pages.map((p) => {
              const on = financePageActive(p.href, router.pathname);
              return (
                <NextLink
                  key={p.href}
                  href={p.href}
                  aria-current={on ? "page" : undefined}
                  className={`px-3 py-2 text-sm whitespace-nowrap border-b-2 -mb-px ${on ? "border-primary text-foreground font-medium" : "border-transparent text-default-500 hover:text-foreground"}`}
                >
                  {p.name}
                </NextLink>
              );
            })}
          </nav>
        )}
        {ready ? <div key={hideAmounts ? "hidden" : "shown"}>{children}</div> : null}
      </div>
    </DefaultLayout>
  );
}
