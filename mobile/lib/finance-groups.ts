// The phone's finance screens in the same groups and names as the web's
// sidebar (config/finance-nav.ts: Overview is the Finance home, then
// Spending, Planning, Net worth, Income & tax, Setup). Read by the Finance
// home's menu (mobile/app/(tabs)/finance/index.tsx) and the More tab's
// Finance section, so the two can't drift. `route` is the screen under
// /finance. Categories is phone-only (the web manages them from Transactions).

import type { Ionicons } from "@expo/vector-icons";
import type { FinanceRoute } from "../components/finance/ui";

type Icon = keyof typeof Ionicons.glyphMap;
export type FinanceScreenGroup = { key: string; name: string; icon: Icon; items: { label: string; icon: Icon; route: FinanceRoute }[] };

export const FINANCE_SCREEN_GROUPS: FinanceScreenGroup[] = [
  {
    key: "spending",
    name: "Spending",
    icon: "swap-horizontal-outline",
    items: [
      { label: "Review", icon: "checkmark-done-outline", route: "review" },
      { label: "Transactions", icon: "list-outline", route: "transactions" },
      { label: "Groups", icon: "albums-outline", route: "groups" },
    ],
  },
  {
    key: "planning",
    name: "Planning",
    icon: "water-outline",
    items: [
      { label: "Budget", icon: "pie-chart-outline", route: "budget" },
      { label: "Cash flow", icon: "water-outline", route: "cash-flow" },
      { label: "Scheduled", icon: "calendar-outline", route: "scheduled" },
      { label: "Goals", icon: "flag-outline", route: "goals" },
    ],
  },
  {
    key: "worth",
    name: "Net worth",
    icon: "trending-up-outline",
    items: [
      { label: "Net worth", icon: "trending-up-outline", route: "net-worth" },
      { label: "Investment changes", icon: "swap-vertical-outline", route: "investment-changes" },
    ],
  },
  {
    key: "income",
    name: "Income & tax",
    icon: "cash-outline",
    items: [
      { label: "Tax outlook", icon: "calculator-outline", route: "tax-outlook" },
      { label: "Paychecks", icon: "cash-outline", route: "paychecks" },
    ],
  },
  {
    key: "setup",
    name: "Setup",
    icon: "options-outline",
    items: [
      { label: "Accounts", icon: "wallet-outline", route: "accounts" },
      { label: "Rules", icon: "git-branch-outline", route: "rules" },
      { label: "Categories", icon: "pricetags-outline", route: "categories" },
    ],
  },
];
