/**
 * One-time copy of gennaroanesi.com's history into home-hub, for the days
 * before finance moved here:
 *   financeAccountSnapshot  → homeFinanceAccountSnapshot (daily balances)
 *   financeHoldingSnapshot  → homeFinanceHoldingSnapshot (daily positions)
 *
 * Accounts are matched by SimpleFIN account id (home-hub's Gennaro
 * connection is a copy of the old token, so the ids are the same), else by
 * the same name; --map "Old name=New name" adds one by hand. A day home-hub
 * already has is never overwritten: its own sync wins. Old positions are
 * keyed by ticker, which is home-hub's holdingKey for anything with one.
 *
 * Re-run safe. Prints the plan and stops unless --yes.
 *
 * Usage:
 *   npx tsx scripts/import-gennaroanesi-snapshots.ts \
 *     --from <gennaroanesi.com prod amplify_outputs.json> \
 *     --to   <home-hub amplify_outputs.json> [--yes] [--map "Old=New"]...
 *
 * Env (from the shell or home-hub's .env.local):
 *   GA_USER / GA_PASS     a gennaroanesi.com login in its admins group
 *   PRD_USER / PRD_PASS   a home-hub login in home-users (TO_USER/TO_PASS override)
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Amplify } from "aws-amplify";
import { signIn, signOut } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { impliedPrice } from "../lib/finance/holding-history";
import { listHoldingSnapshots } from "../lib/finance/data";

/* eslint-disable @typescript-eslint/no-explicit-any */

const envPath = path.join(process.cwd(), ".env.local");
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

const argv = process.argv;
const arg = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
};
const maps = argv.flatMap((a, i) => (a === "--map" && argv[i + 1] ? [argv[i + 1]] : []));
const apply = argv.includes("--yes");

async function listAll(model: any): Promise<any[]> {
  const out: any[] = [];
  let nextToken: string | null | undefined = null;
  do {
    const r: any = await model.list({ limit: 1000, nextToken });
    if (r.errors?.length) throw new Error(r.errors[0].message);
    out.push(...(r.data ?? []));
    nextToken = r.nextToken;
  } while (nextToken);
  return out;
}

async function session(outputs: any, user: string | undefined, pass: string | undefined, who: string) {
  if (!user || !pass) throw new Error(`Set the ${who} login (see the header)`);
  Amplify.configure(outputs, { ssr: false });
  await signOut().catch(() => {});
  const r = await signIn({ username: user, password: pass });
  if (!r.isSignedIn) throw new Error(`${who} sign-in incomplete: ${JSON.stringify(r.nextStep)}`);
  return generateClient({ authMode: "userPool" }) as any;
}

async function main() {
  const fromPath = arg("from");
  const toPath = arg("to");
  if (!fromPath || !toPath) throw new Error("Usage: --from <gennaroanesi outputs> --to <home-hub outputs> [--yes] [--map \"Old=New\"]");

  // ── Read from gennaroanesi.com ───────────────────────────────────────────
  const src = await session(JSON.parse(readFileSync(fromPath, "utf8")), process.env.GA_USER, process.env.GA_PASS, "gennaroanesi.com (GA_USER/GA_PASS)");
  const [oldAccounts, oldBalances, oldPositions] = await Promise.all([
    listAll(src.models.financeAccount),
    listAll(src.models.financeAccountSnapshot),
    listAll(src.models.financeHoldingSnapshot),
  ]);
  await signOut().catch(() => {});
  console.log(`gennaroanesi.com: ${oldAccounts.length} accounts, ${oldBalances.length} balance days, ${oldPositions.length} position days`);

  // ── Plan against home-hub ────────────────────────────────────────────────
  const dst = await session(JSON.parse(readFileSync(toPath, "utf8")), process.env.TO_USER ?? process.env.PRD_USER, process.env.TO_PASS ?? process.env.PRD_PASS, "home-hub (PRD_USER/PRD_PASS)");
  const [accounts, haveBalances, havePositions] = await Promise.all([
    listAll(dst.models.homeFinanceAccount),
    listAll(dst.models.homeFinanceAccountSnapshot),
    listHoldingSnapshots(dst),
  ]);

  const byName = new Map(accounts.map((a) => [a.name.trim().toLowerCase(), a]));
  const bySf = new Map(accounts.filter((a) => a.simplefinAccountId).map((a) => [a.simplefinAccountId, a]));
  const manual = new Map(maps.map((m) => m.split("=").map((s) => s.trim().toLowerCase()) as [string, string]));
  const target = new Map<string, any>();
  for (const o of oldAccounts) {
    const hit = (o.simplefinAccountId && bySf.get(o.simplefinAccountId)) || byName.get(manual.get(o.name.trim().toLowerCase()) ?? "") || byName.get(o.name.trim().toLowerCase());
    if (hit) target.set(o.id, hit);
  }
  const oldName = new Map(oldAccounts.map((o) => [o.id, o.name]));
  for (const o of oldAccounts) console.log(`  ${o.name.padEnd(28)} → ${target.get(o.id)?.name ?? "(no match: skipped; add --map)"}`);

  const balanceDays = new Set(haveBalances.map((s) => `${s.accountId}|${s.date}`));
  const positionDays = new Set(havePositions.map((s) => `${s.accountId}|${s.date}|${s.holdingKey}`));
  const capturedAt = new Date().toISOString();

  const balanceRows = oldBalances
    .filter((s) => target.has(s.accountId))
    .map((s) => ({
      accountId: target.get(s.accountId).id,
      date: s.date,
      balance: s.balance ?? 0,
      inflow: s.inflow ?? 0,
      outflow: s.outflow ?? 0,
      txCount: s.txCount ?? 0,
      capturedAt: s.capturedAt ?? capturedAt,
    }))
    .filter((r) => !balanceDays.has(`${r.accountId}|${r.date}`));

  const positionRows = oldPositions
    .filter((s) => target.has(s.accountId) && s.ticker)
    .map((s) => {
      const quantity = s.quantity ?? 0;
      const marketValue = s.marketValue ?? (s.price != null ? quantity * s.price : null);
      return {
        accountId: target.get(s.accountId).id,
        date: s.date,
        holdingKey: String(s.ticker).trim().toUpperCase(),
        ticker: String(s.ticker).trim().toUpperCase(),
        quantity,
        price: s.price ?? impliedPrice(quantity, marketValue),
        marketValue,
        costBasisTotal: s.costBasis ?? null,
        capturedAt: s.capturedAt ?? capturedAt,
      };
    })
    .filter((r) => !positionDays.has(`${r.accountId}|${r.date}|${r.holdingKey}`));

  const span = (rows: { date: string }[]) => (rows.length ? `${rows.reduce((m, r) => (r.date < m ? r.date : m), "9")} → ${rows.reduce((m, r) => (r.date > m ? r.date : m), "")}` : "none");
  const skipped = oldBalances.filter((s) => !target.has(s.accountId)).length;
  console.log(`home-hub: ${balanceRows.length} balance days to copy (${span(balanceRows)}), ${positionRows.length} position days (${span(positionRows)})`);
  if (skipped) console.log(`  ${skipped} balance days skipped for unmatched accounts: ${[...new Set(oldBalances.filter((s) => !target.has(s.accountId)).map((s) => oldName.get(s.accountId)))].join(", ")}`);
  if (!apply) {
    console.log("\nDry run. Re-run with --yes to copy.");
    return;
  }

  const failures: string[] = [];
  let done = 0;
  for (const r of balanceRows) {
    const res = await dst.models.homeFinanceAccountSnapshot.create(r);
    if (res.errors?.length) failures.push(`balance ${r.accountId} ${r.date}: ${res.errors[0].message}`);
    else done++;
  }
  console.log(`balances: ${done} copied`);
  done = 0;
  for (const r of positionRows) {
    const res = await dst.models.homeFinanceHoldingSnapshot.create(r);
    if (res.errors?.length) failures.push(`position ${r.holdingKey} ${r.date}: ${res.errors[0].message}`);
    else done++;
  }
  console.log(`positions: ${done} copied`);
  if (failures.length) {
    console.log(`\n${failures.length} failed:`);
    for (const f of failures.slice(0, 50)) console.log(`  ${f}`);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
