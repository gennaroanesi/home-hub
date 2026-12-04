// Rule-based transaction categories for household finance. Ported from
// gennaroanesi.com (components/finance/categories.ts). Pure: shared by the
// pages, the finance ops and the finance-sync Lambda.
//
// Household differences from the personal version:
//  - Money IN that a rule calls "Transfers" is a member funding the joint
//    account, so it becomes CONTRIBUTION (household income), unless the
//    sync paired it with an outflow from another tracked account.
//  - Mortgage and car payments are ordinary budgeted spending here; only
//    real internal movement is excluded (see EXCLUDED_FROM_BUDGET).

import rulesData from "./category-rules.json";

/** accountIds: only transactions in these accounts (empty / missing = every account). */
export type CategoryRule = { pattern: string; category: string | null; personId?: string | null; ledger?: string | null; accountIds?: string[] | null };

/** Whether a rule applies to a transaction's account. A rule for accounts never matches a row whose account isn't known. */
export function ruleAppliesToAccount(rule: CategoryRule, accountId: string | null | undefined): boolean {
  const ids = (rule.accountIds ?? []).filter(Boolean);
  return !ids.length || (!!accountId && ids.includes(accountId));
}

/** Bundled fallback rules (first match wins). */
export const CATEGORY_RULES: CategoryRule[] = (rulesData.rules ?? []) as CategoryRule[];

export const UNCATEGORIZED = "Uncategorized";
export const REFUND_CATEGORY = "Refund";
export const TRANSFER_CATEGORY = "Transfers";
/** A household member moving money into the joint account. */
export const CONTRIBUTION_CATEGORY = "Contribution";
export const CARD_PAYMENT_CATEGORY = "Credit Card Payment";

/**
 * Not spending and not income: money between the household's own accounts,
 * or a card payment settling charges already counted. Everything else,
 * mortgage included, is budgetable.
 */
export const EXCLUDED_FROM_BUDGET = new Set<string>([TRANSFER_CATEGORY, CARD_PAYMENT_CATEGORY, "Investments"]);

export function isExcludedFromBudget(category: string): boolean {
  return EXCLUDED_FROM_BUDGET.has(category);
}

// ── Sub-categories ──────────────────────────────────────────────────────────

/** Sub-categories are named "Parent: Child" ("Baby: Furniture"); a line on the parent covers them all. */
export const SUBCATEGORY_SEPARATOR = ": ";

/** Trimmed, single-spaced, and "Parent:Child" (or "Parent > Child", inventory's way) spelled "Parent: Child". */
export function normalizeCategoryName(name: string): string {
  return name
    .split(/[:>›]/)
    .map((p) => p.trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .join(SUBCATEGORY_SEPARATOR);
}

export function categoryCovers(lineCategory: string, category: string): boolean {
  return category === lineCategory || category.startsWith(lineCategory + SUBCATEGORY_SEPARATOR);
}

/** The most specific of `lineCategories` that covers `category`, or null. */
export function coveringCategory(category: string, lineCategories: Iterable<string>): string | null {
  let best: string | null = null;
  for (const c of lineCategories) if (categoryCovers(c, category) && (best == null || c.length > best.length)) best = c;
  return best;
}

/**
 * Whether a transaction's category part `category` belongs to a budget row
 * for `wanted` (a line's categories, or one Not budgeted category):
 * - `exact`: only that very category (a Not budgeted row is one exact category);
 * - else `wanted` covers it ("Travel" covers "Travel: Seattle"), unless one of
 *   `except` (the other lines' categories) covers it more specifically: a
 *   sub-category with a line of its own belongs to that line.
 */
export function categoryOwnedBy(category: string, wanted: string[], opts: { exact?: boolean; except?: string[] } = {}): boolean {
  const c = category.toLowerCase();
  const want = wanted.map((w) => w.toLowerCase());
  if (opts.exact) return want.includes(c);
  const mine = coveringCategory(c, want);
  if (mine == null) return false;
  const other = coveringCategory(c, (opts.except ?? []).map((x) => x.toLowerCase()).filter((x) => !want.includes(x)));
  return other == null || other.length <= mine.length;
}

/** Categories that are money in, not spending. */
export const INCOME_CATEGORIES = new Set<string>(["Income", CONTRIBUTION_CATEGORY, "Interest"]);

/** Income: the income categories and any sub-category of Income ("Income: RSU", "Income: Bonus"). */
export function isIncomeCategory(c: string | null | undefined): boolean {
  return !!c && (INCOME_CATEGORIES.has(c) || c.startsWith("Income: "));
}

/** Every category the rule table knows, plus the structural ones, sorted. */
export function allCategories(rules: CategoryRule[] = CATEGORY_RULES): string[] {
  const set = new Set<string>([CONTRIBUTION_CATEGORY, REFUND_CATEGORY, TRANSFER_CATEGORY]);
  for (const r of rules) if (r.category) set.add(r.category);
  return [...set].sort((a, b) => a.localeCompare(b));
}

/**
 * Categories the LLM fallback may pick from a description alone. Structural
 * buckets depend on direction or pairing, not merchant text.
 */
export function classifiableCategories(rules: CategoryRule[] = CATEGORY_RULES): string[] {
  return allCategories(rules).filter(
    (c) => !EXCLUDED_FROM_BUDGET.has(c) && c !== REFUND_CATEGORY && c !== CONTRIBUTION_CATEGORY && c !== "Income",
  );
}

/** Rule rows from the DB → ordered active rules; bundled rules when the table is empty. */
export function rulesFromDbRows(
  rows: Array<{
    pattern?: string | null;
    category?: string | null;
    personId?: string | null;
    ledger?: string | null;
    accountIds?: Array<string | null> | null;
    sortOrder?: number | null;
    active?: boolean | null;
  }>,
): CategoryRule[] {
  const usable = rows.filter((r) => r.active !== false && r.pattern && (r.category || r.personId || r.ledger?.trim()));
  if (usable.length === 0) return CATEGORY_RULES;
  const accountsOf = (r: (typeof usable)[number]) => (r.accountIds ?? []).filter((x): x is string => !!x);
  // Rules for particular accounts come first, then the ones for every account; each in its order.
  return [...usable]
    .sort((a, b) => Number(accountsOf(b).length > 0) - Number(accountsOf(a).length > 0) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map((r) => ({ pattern: r.pattern as string, category: r.category ?? null, personId: r.personId ?? null, ledger: r.ledger?.trim() || null, accountIds: accountsOf(r) }));
}

/** `/regex/flags` or a case-insensitive substring. A bad regex falls back to substring. */
export function patternMatches(pattern: string, text: string): boolean {
  const p = pattern.trim();
  if (!p) return false;
  const regexForm = p.match(/^\/(.+)\/([imsu]*)$/);
  if (regexForm) {
    try {
      return new RegExp(regexForm[1], regexForm[2]).test(text);
    } catch {
      /* substring below */
    }
  }
  return text.toLowerCase().includes(p.toLowerCase());
}

// Payment-processor prefixes that hide the merchant ("SQ *BLUE BOTTLE").
const PROCESSOR_PREFIX = /^(paypal\s*\*|sq\s*\*|sp\s+|aplpay\s+|pwp\s+|dojo\s*\*|zettle\s*\*|tst\s*\*|py\s*\*|ic\*\s*)+/i;

export function stripProcessorPrefix(description: string): string {
  return description.replace(PROCESSOR_PREFIX, "").trim();
}

/** A starting point for "remember for similar": the first merchant-looking words. */
export function suggestPattern(description: string | null | undefined): string {
  const words = stripProcessorPrefix(description ?? "")
    .split(/\s+/)
    .filter((w) => /^[A-Za-z][A-Za-z&'.-]{2,}$/.test(w));
  return words.slice(0, 2).join(" ").toUpperCase();
}

/**
 * Money in under this category is a refund that comes off that category's
 * spending: anything spending-like. Not internal movement, income, the
 * catch-all Refund bucket (a refund we couldn't place) or Uncategorized.
 */
export function isRefundableCategory(category: string | null | undefined): boolean {
  const c = (category ?? "").trim();
  return !!c && !EXCLUDED_FROM_BUDGET.has(c) && !isIncomeCategory(c) && c !== REFUND_CATEGORY && c !== UNCATEGORIZED;
}

type InferInput = {
  /** The row's account: rules for particular accounts only match theirs. */
  accountId?: string | null;
  description?: string | null;
  type?: string | null;
  amount?: number | null;
  category?: string | null;
  lineItems?: string | null;
};

function isInflow(tx: InferInput): boolean {
  if (tx.type === "EXPENSE") return false;
  if (tx.type === "INCOME") return true;
  return (tx.amount ?? 0) > 0;
}

function ruleHits(rule: CategoryRule, desc: string, stripped: string): boolean {
  return patternMatches(rule.pattern, desc) || (stripped !== desc && patternMatches(rule.pattern, stripped));
}

/**
 * Category, attributed person and budget (ledger) for a transaction. Each
 * is decided independently: the first rule with a category decides the
 * category, the first with a personId the person, the first with a ledger
 * the budget, so a rule like "transfer from … 1234 → Gennaro" can sit next
 * to the generic transfer rule.
 *
 * Refunds: money in keeps a spending rule's category, so "AMAZON" money in
 * is Shopping and comes off Shopping's spending (lib/finance/budget.ts). A
 * rule whose category is Refund ("…REFUND…") only marks the row as one: the
 * next rule with a real category decides it, and it stays Refund only when
 * none matches. lib/finance/refunds.ts then prefers the original purchase's
 * category when it can find that purchase.
 */
export function classify(
  tx: InferInput,
  rules: CategoryRule[] = CATEGORY_RULES,
): { category: string | null; personId: string | null; ledger: string | null } {
  let category: string | null = null;
  let personId: string | null = null;
  let ledger: string | null = null;
  const desc = (tx.description ?? "").trim();
  if (desc) {
    const stripped = stripProcessorPrefix(desc);
    let refundMarked = false;
    for (const rule of rules) {
      if (category && personId && ledger) break;
      if (!ruleAppliesToAccount(rule, tx.accountId) || !ruleHits(rule, desc, stripped)) continue;
      if (!personId && rule.personId) personId = rule.personId;
      if (!category && rule.category === REFUND_CATEGORY) refundMarked = true;
      else if (!category && rule.category) category = rule.category;
      if (!ledger && rule.ledger) ledger = rule.ledger;
    }
    // A refund-marked row whose merchant no rule knows stays Refund; one
    // that some rule calls income or a transfer isn't spending to undo.
    if (refundMarked && !isRefundableCategory(category)) category = REFUND_CATEGORY;
  }
  if (tx.type === "TRANSFER") category = TRANSFER_CATEGORY;
  else if (category && isInflow(tx) && category === TRANSFER_CATEGORY) category = CONTRIBUTION_CATEGORY;
  if (!category && tx.type === "INCOME") category = "Income";
  return { category, personId, ledger };
}

/** Category alone (see classify). Null = no rule matched and the type implies nothing. */
export function inferCategory(tx: InferInput, rules: CategoryRule[] = CATEGORY_RULES): string | null {
  return classify(tx, rules).category;
}

/**
 * What to group by: for an itemized charge, its largest item's category
 * (the items, not the charge, carry categories; see categoryParts); else
 * the stored category, else inferred, else Uncategorized.
 */
export function effectiveCategory(tx: InferInput, rules: CategoryRule[] = CATEGORY_RULES): string {
  const items = parseLineItems(tx);
  if (items) return [...itemTotals(items)].sort((a, b) => b[1] - a[1])[0][0];
  const set = (tx.category ?? "").trim();
  if (set) return set;
  return inferCategory(tx, rules) ?? UNCATEGORIZED;
}

// ── Line items ────────────────────────────────────────────────────────────────
// A charge that spans categories (an Amazon shipment: diapers and a patio
// cover) carries `lineItems`, a JSON string of [{ name, amount, category,
// quantity? }]. Its spending then counts per item category instead of the
// charge's own. Ported from gennaroanesi.com.

/** `ledger`: whose budget the item counts in, when not the charge's (lib/finance/ledger.ts). */
export type LineItem = { name?: string | null; amount: number; category: string; quantity?: number | null; ledger?: string | null };

/**
 * The stored lineItems, validated, or null when absent, empty or
 * malformed. Lenient: a row without a numeric amount or a category is
 * dropped, so a partial import can't break the totals. Accepts the JSON
 * string or an already-parsed array (AWSJSON-style round trips).
 */
export function parseLineItems(tx: { lineItems?: unknown }): LineItem[] | null {
  let parsed: unknown = tx.lineItems;
  try {
    while (typeof parsed === "string") parsed = parsed.trim() ? JSON.parse(parsed) : null;
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const items: LineItem[] = [];
  for (const it of parsed as Array<Record<string, unknown>>) {
    const amount = Number(it?.amount);
    const category = String(it?.category ?? "").trim();
    if (!Number.isFinite(amount) || !category) continue;
    const ledger = typeof it?.ledger === "string" && it.ledger.trim() ? it.ledger.trim() : null;
    items.push({ name: it?.name == null ? null : String(it.name), amount: Math.abs(amount), category, quantity: it?.quantity == null ? null : Number(it.quantity), ...(ledger ? { ledger } : {}) });
  }
  return items.length ? items : null;
}

function itemTotals(items: LineItem[]): Map<string, number> {
  const byCat = new Map<string, number>();
  for (const it of items) byCat.set(it.category, (byCat.get(it.category) ?? 0) + it.amount);
  return byCat;
}

/**
 * A transaction's magnitude split by category: per item category, scaled so
 * the parts sum exactly to |amount| (tax, shipping and rounding make the raw
 * item sum differ); a single part under effectiveCategory when not itemized.
 * Every category total should go through this, so itemized and plain rows
 * add up the same way.
 */
export function categoryParts(tx: InferInput, rules: CategoryRule[] = CATEGORY_RULES): Array<{ category: string; amount: number }> {
  const magnitude = Math.abs(tx.amount ?? 0);
  const items = parseLineItems(tx);
  const raw = items ? items.reduce((s, i) => s + i.amount, 0) : 0;
  if (!items || raw <= 0) return [{ category: effectiveCategory(tx, rules), amount: magnitude }];
  return [...itemTotals(items)].map(([category, amount]) => ({ category, amount: (amount * magnitude) / raw }));
}
