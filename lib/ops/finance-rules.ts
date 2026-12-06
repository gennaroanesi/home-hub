// Category rules (how transactions get a category, a contributor and a
// budget; first match wins, top to bottom), for every surface: the web and
// phone Rules pages, Janet, the API. One set of checks (a pattern, a valid
// /regex/, something to set, a real person / account) and one ordering.
// Re-applying rules to stored rows is planRuleChanges (lib/finance/rule-tools.ts).

import { z } from "zod/v4";
import { CATEGORY_RULES } from "../finance/categories";
import { normalizeCategoryName, rememberCategories } from "../finance/category-list";
import { listAccounts, listCategoryRules } from "../finance/data";
import { moveRuleUpdates, newRuleSortOrder, ruleSaveError } from "../finance/rule-tools";
import { listAllPages } from "../list-all";
import { OpError, defineOp } from "./define";

/* eslint-disable @typescript-eslint/no-explicit-any */

const RuleOut = z.object({
  id: z.string(),
  pattern: z.string(),
  category: z.string().nullable(),
  personId: z.string().nullable(),
  ledger: z.string().nullable(),
  accountIds: z.array(z.string()),
  active: z.boolean(),
  sortOrder: z.number(),
});
const ruleOut = (r: any): z.infer<typeof RuleOut> => ({
  id: r.id,
  pattern: r.pattern,
  category: r.category ?? null,
  personId: r.personId ?? null,
  ledger: r.ledger ?? null,
  accountIds: (r.accountIds ?? []).filter(Boolean),
  active: r.active !== false,
  sortOrder: r.sortOrder ?? 0,
});

export const saveFinanceRule = defineOp({
  name: "save_finance_rule",
  domain: "finance",
  access: "write",
  description:
    "Add or change a category rule: transactions whose description contains pattern (or matches /regex/flags) get its category, contributor " +
    "(personId, money in) and budget (ledger: 'household' or a person id). accountIds limits it to those accounts (tried before rules for every account). " +
    "Without ruleId it's added at the top (position 'bottom' for last). Only the fields given change. It applies to new transactions; " +
    "stored ones change when rules are re-applied.",
  input: z.object({
    ruleId: z.string().optional(),
    pattern: z.string().optional(),
    category: z.string().nullable().optional(),
    personId: z.string().nullable().optional(),
    ledger: z.string().nullable().optional(),
    accountIds: z.array(z.string()).optional(),
    notes: z.string().nullable().optional(),
    active: z.boolean().optional(),
    position: z.enum(["top", "bottom"]).optional().describe("New rules: where in the list (default top)"),
  }),
  output: z.object({ rule: RuleOut, newCategories: z.array(z.string()) }),
  async run(ctx, input) {
    const M = ctx.client.models;
    const before = input.ruleId ? (await M.homeFinanceCategoryRule.get({ id: input.ruleId })).data : null;
    if (input.ruleId && !before) throw new OpError(`No rule ${input.ruleId}`);
    const patch: Record<string, unknown> = {};
    if (input.pattern !== undefined) patch.pattern = input.pattern.trim();
    if (input.category !== undefined) patch.category = normalizeCategoryName(input.category ?? "") || null;
    if (input.personId !== undefined) {
      if (input.personId && !(await M.homePerson.get({ id: input.personId })).data) throw new OpError(`No person ${input.personId}`);
      patch.personId = input.personId || null;
    }
    if (input.ledger !== undefined) {
      if (input.ledger && input.ledger !== "household" && !(await M.homePerson.get({ id: input.ledger })).data)
        throw new OpError(`ledger is "household" or a person id, not "${input.ledger}"`);
      patch.ledger = input.ledger || null;
    }
    if (input.accountIds !== undefined) {
      const known = new Set((await listAccounts(ctx.client)).map((a: any) => a.id));
      const missing = input.accountIds.filter((id) => !known.has(id));
      if (missing.length) throw new OpError(`No account ${missing.join(", ")}`);
      patch.accountIds = [...new Set(input.accountIds)];
    }
    if (input.notes !== undefined) patch.notes = input.notes?.trim() || null;
    if (input.active !== undefined) patch.active = input.active;
    const merged = { ...(before ?? {}), ...patch } as any;
    const problem = ruleSaveError({ pattern: merged.pattern ?? "", category: merged.category, personId: merged.personId, ledger: merged.ledger });
    if (problem) throw new OpError(problem);

    const r = before
      ? await M.homeFinanceCategoryRule.update({ id: before.id, ...patch })
      : await M.homeFinanceCategoryRule.create({
          active: true,
          accountIds: [],
          ...patch,
          sortOrder: newRuleSortOrder(await listCategoryRules(ctx.client), input.position ?? "top"),
        });
    if (r.errors?.length || !r.data) throw new Error(r.errors?.[0]?.message ?? "Couldn't save the rule");
    const newCategories = patch.category ? await rememberCategories(ctx.client, [patch.category as string]) : [];
    return { rule: ruleOut(r.data), newCategories };
  },
});

export const moveFinanceRule = defineOp({
  name: "move_finance_rule",
  domain: "finance",
  access: "write",
  description: "Move a category rule one step up or down the list (first match wins).",
  input: z.object({ ruleId: z.string(), direction: z.enum(["up", "down"]) }),
  output: z.object({ moved: z.boolean() }),
  async run(ctx, { ruleId, direction }) {
    const rows = await listCategoryRules(ctx.client);
    const i = rows.findIndex((r) => r.id === ruleId);
    if (i < 0) throw new OpError(`No rule ${ruleId}`);
    const updates = moveRuleUpdates(rows, i, direction === "up" ? -1 : 1);
    for (const u of updates) {
      const r = await ctx.client.models.homeFinanceCategoryRule.update(u);
      if (r.errors?.length) throw new Error(r.errors[0].message);
    }
    return { moved: updates.length > 0 };
  },
});

export const deleteFinanceRule = defineOp({
  name: "delete_finance_rule",
  domain: "finance",
  access: "write",
  description: "Delete a category rule by its ID. Transactions it already categorized keep their category.",
  input: z.object({ ruleId: z.string() }),
  output: z.object({ deleted: z.object({ id: z.string(), pattern: z.string() }) }),
  async run(ctx, { ruleId }) {
    const { data: rule } = await ctx.client.models.homeFinanceCategoryRule.get({ id: ruleId });
    if (!rule) throw new OpError(`No rule ${ruleId}`);
    const r = await ctx.client.models.homeFinanceCategoryRule.delete({ id: ruleId });
    if (r.errors?.length) throw new Error(r.errors[0].message);
    return { deleted: { id: ruleId, pattern: rule.pattern } };
  },
});

export const copyDefaultFinanceRules = defineOp({
  name: "copy_default_finance_rules",
  domain: "finance",
  access: "write",
  description: "Start the rule list from the built-in rules (only while it's empty), so they can be edited.",
  input: z.object({}),
  output: z.object({ copied: z.number() }),
  async run(ctx) {
    if ((await listAllPages<any>(ctx.client.models.homeFinanceCategoryRule)).length) throw new OpError("There are rules already");
    let order = 0;
    for (const r of CATEGORY_RULES) {
      const res = await ctx.client.models.homeFinanceCategoryRule.create({ pattern: r.pattern, category: r.category, sortOrder: (order += 100), active: true });
      if (res.errors?.length) throw new Error(res.errors[0].message);
    }
    return { copied: CATEGORY_RULES.length };
  },
});

export const financeRuleOps = [saveFinanceRule, moveFinanceRule, deleteFinanceRule, copyDefaultFinanceRules] as const;
