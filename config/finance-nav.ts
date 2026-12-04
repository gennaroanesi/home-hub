// The Finance pages, in groups: the sidebar shows one entry per group
// (config/nav.ts), and every finance page shows its group's pages as tabs
// under the title (components/finance/finance-shell.tsx). Page addresses
// never change, so links, bookmarks and the phone's deep links keep working.
// The phone's Finance home lists its screens in the same groups (GROUPS in
// mobile/app/(tabs)/finance/index.tsx); keep the two in step.

import type { IconType } from "react-icons";
import { FaChartLine, FaExchangeAlt, FaMoneyCheckAlt, FaSlidersH, FaWallet, FaWater } from "react-icons/fa";

export type FinancePage = { name: string; href: string };
export type FinanceGroup = {
  key: string;
  name: string;
  icon: IconType;
  pages: FinancePage[];
  /** Other routes that belong to the group (detail pages). */
  also?: string[];
};

export const FINANCE_GROUPS: FinanceGroup[] = [
  { key: "overview", name: "Overview", icon: FaWallet, pages: [{ name: "Overview", href: "/finance" }] },
  {
    key: "spending",
    name: "Spending",
    icon: FaExchangeAlt,
    pages: [
      { name: "Review", href: "/finance/review" },
      { name: "Transactions", href: "/finance/transactions" },
      { name: "Groups", href: "/finance/groups" },
    ],
  },
  {
    key: "planning",
    name: "Planning",
    icon: FaWater,
    pages: [
      { name: "Budget", href: "/finance/budget" },
      { name: "Cash flow", href: "/finance/cash-flow" },
      { name: "Scheduled", href: "/finance/scheduled" },
      { name: "Goals", href: "/finance/goals" },
    ],
  },
  {
    key: "worth",
    name: "Net worth",
    icon: FaChartLine,
    pages: [
      { name: "Net worth", href: "/finance/net-worth" },
      { name: "Investment changes", href: "/finance/investment-changes" },
    ],
    also: ["/finance/loans"],
  },
  {
    key: "income",
    name: "Income & tax",
    icon: FaMoneyCheckAlt,
    pages: [
      { name: "Tax outlook", href: "/finance/tax-outlook" },
      { name: "Paychecks", href: "/finance/paychecks" },
      { name: "Invoices", href: "/finance/invoices" },
    ],
  },
  {
    // How finance is set up: the accounts and how transactions get categorized.
    key: "setup",
    name: "Setup",
    icon: FaSlidersH,
    pages: [
      { name: "Accounts", href: "/finance/accounts" },
      { name: "Rules", href: "/finance/rules" },
    ],
  },
];

const under = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/** Whether a page's tab is the current one (the overview only on itself). */
export function financePageActive(href: string, pathname: string): boolean {
  return href === "/finance" ? pathname === "/finance" : under(pathname, href);
}

/** The group a finance route belongs to (null outside finance). */
export function financeGroupFor(pathname: string): FinanceGroup | null {
  return FINANCE_GROUPS.find((g) => g.pages.some((p) => financePageActive(p.href, pathname)) || (g.also ?? []).some((h) => under(pathname, h))) ?? null;
}
