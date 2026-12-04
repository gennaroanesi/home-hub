// Change a budget line from the phone, with the web editor's fields
// (components/finance/budget-line-modal.tsx): kind, name, categories (or the
// savings account / a contribution's person and income categories), amount
// and period, and either correct the version shown in place or set the line
// for a range of dates (save_finance_budget versions it: the versions around
// the range are trimmed or split, other months keep theirs). Also: why it
// changed, notes, and ending the line. New spending lines: NewBudgetLineModal.

import { useEffect, useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { callOp } from "../../lib/ops";
import { usePeople } from "../../lib/use-people";
import { NotesField } from "../NotesField";
import { useChipSearch } from "../ChipSearch";
import { BUDGET_PERIODS, type BudgetPeriod } from "../../../lib/finance/budget";
import { isIncomeCategory } from "../../../lib/finance/categories";
import { fmtDate, monthEnd, todayIso } from "../../../lib/finance/dates";
import { HOUSEHOLD, financePeople } from "../../../lib/finance/ledger";
import { CategorySheet, DateField, Field, FormSheet, Input, PersonChips, cleanAmount, ff, forgetFinanceCategories } from "./form";
import { ACCENT, Chip, fs, useFinanceAccounts } from "./ui";

type Kind = "EXPENSE" | "INCOME" | "SAVINGS";
/** A savings line with no account: what's kept in the budget (RSUs held, cash left over). */
const KEEP = "__keep__";
const PER: Record<BudgetPeriod, string> = { MONTHLY: "Monthly", QUARTERLY: "Quarterly", SEMIANNUALLY: "Half-yearly", ANNUALLY: "Yearly", ONCE: "One-off" };

export type BudgetLineRef = {
  seriesId: string;
  /** The version shown. */
  id?: string;
  name: string;
  amount: number;
  period: string;
  kind?: Kind;
  ledger?: string;
  categories?: string[];
  personId?: string | null;
  accountId?: string | null;
  accountIds?: string[] | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  notes?: string | null;
  /** Spending / savings: the income / contribution line (seriesId) that pays for it (null = the default). */
  fundedBy?: string | null;
  /** Income with categories: also the person's default line. */
  fundingDefault?: boolean | null;
  /** One amount for these dates (a one-off line with an end): edited with its own dates. */
  span?: { from: string; to: string };
};

export function BudgetLineModal({
  line,
  from,
  fundingLines = [],
  onClose,
  onSaved,
}: {
  line: BudgetLineRef | null;
  from: string;
  /** This budget's income / contribution lines: what can pay for a line. */
  fundingLines?: Array<{ seriesId: string; name: string; person?: string | null }>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { people } = usePeople();
  const accounts = useFinanceAccounts();
  const [kind, setKind] = useState<Kind>("EXPENSE");
  const [name, setName] = useState("");
  const [cats, setCats] = useState<string[]>([]);
  const [personId, setPersonId] = useState("");
  // SAVINGS: KEEP for a Keep line, else "" with the accounts in accountIds.
  const [accountId, setAccountId] = useState("");
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const toggleAccount = (id: string) => {
    setAccountId("");
    setAccountIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  };
  const [amount, setAmount] = useState("");
  const [period, setPeriod] = useState<BudgetPeriod>("MONTHLY");
  const [mode, setMode] = useState<"correct" | "range">("range");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [label, setLabel] = useState("");
  const [notes, setNotes] = useState("");
  const [picking, setPicking] = useState(false);
  const [fundedBy, setFundedBy] = useState("");
  const [fundingDefault, setFundingDefault] = useState(false);
  const [busy, setBusy] = useState(false);

  const versionFrom = line?.span?.from ?? line?.effectiveFrom ?? null;
  const versionTo = line?.span?.to ?? line?.effectiveTo ?? null;

  useEffect(() => {
    if (!line) return;
    const k = line.kind ?? "EXPENSE";
    setKind(k);
    setName(line.name);
    setCats(line.categories ?? []);
    setPersonId(line.personId ?? "");
    const ids = line.accountIds?.length ? line.accountIds : line.accountId ? [line.accountId] : [];
    setAccountIds(ids);
    setAccountId(k === "SAVINGS" && !ids.length ? KEEP : "");
    setAmount(String(line.amount ?? ""));
    setPeriod((line.period ?? "MONTHLY") as BudgetPeriod);
    // Same defaults as the web: a stretch of dates keeps its own dates; a
    // version starting on or after the change date is corrected in place.
    if (line.span) {
      setMode("range");
      setStart(line.span.from);
      setEnd(line.span.to);
    } else {
      setMode(line.id && (line.effectiveFrom ?? "") >= from ? "correct" : "range");
      setStart(from);
      setEnd("");
    }
    setLabel("");
    setNotes(line.notes ?? "");
    setFundedBy(line.fundedBy ?? "");
    setFundingDefault(!!line.fundingDefault);
  }, [line, from]);

  const cashAccounts = accounts.filter((a) => (a.active && a.type !== "LOAN" && a.type !== "CREDIT") || accountIds.includes(a.id));
  const accountSearch = useChipSearch(cashAccounts, (a) => a.name, (a) => accountIds.includes(a.id));

  if (!line) return null;
  const personal = (line.ledger ?? HOUSEHOLD) !== HOUSEHOLD;
  const correcting = mode === "correct" && !!line.id;
  const isSpan = !!line.span;
  const d = (iso: string | null) => (iso ? fmtDate(iso, { month: "short", day: "numeric", year: "numeric" }) : "?");

  async function save() {
    if (!line) return;
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) return Alert.alert("Enter an amount");
    if (kind === "SAVINGS" && accountId !== KEEP && !accountIds.length) return Alert.alert("Pick the accounts, or Keep (no account)");
    if (kind === "EXPENSE" && cats.length && cats.every(isIncomeCategory)) {
      return Alert.alert("Those are income categories", "Make this an Income line, with them under “Counts only”.");
    }
    if (!correcting && end && end < start) return Alert.alert("The end date is before the start");
    setBusy(true);
    const r = await callOp("save_finance_budget", {
      seriesId: line.seriesId,
      kind,
      name: name.trim() || undefined,
      ...(kind === "EXPENSE"
        ? { categories: cats }
        : kind === "SAVINGS"
          ? { accountIds: accountId === KEEP ? [] : accountIds }
          : { categories: cats.filter(isIncomeCategory), ...(personal ? {} : { personId: personId || undefined }), fundingDefault: fundingDefault && cats.some(isIncomeCategory) }),
      ...(kind !== "INCOME" ? { fundedBy: fundedBy || null } : {}),
      amount: n,
      period,
      ...(correcting ? { versionId: line.id } : { effectiveFrom: start, ...(end ? { effectiveTo: end } : {}) }),
      ...(label.trim() ? { label: label.trim() } : {}),
      notes: notes.trim() || null,
    });
    setBusy(false);
    if ("error" in r) return Alert.alert("Couldn't save", r.error);
    forgetFinanceCategories();
    onSaved();
  }

  function endLine() {
    if (!line) return;
    const endOn = monthEnd(todayIso());
    Alert.alert(`End “${line.name}”?`, `It stops after ${d(endOn)}. Past months keep it.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "End",
        style: "destructive",
        onPress: async () => {
          setBusy(true);
          const r = await callOp("save_finance_budget", { seriesId: line.seriesId, endOn });
          setBusy(false);
          if ("error" in r) return Alert.alert("Couldn't end it", r.error);
          onSaved();
        },
      },
    ]);
  }

  const catChips = (list: string[], addLabel: string) => (
    <View style={fs.chipRow}>
      {list.map((c) => (
        <Chip key={c} label={`${c} ✕`} on onPress={() => setCats(cats.filter((x) => x !== c))} />
      ))}
      <Pressable onPress={() => setPicking(true)} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 6 }} hitSlop={6}>
        <Ionicons name="add" size={16} color={ACCENT} />
        <Text style={{ color: ACCENT }}>{addLabel}</Text>
      </Pressable>
    </View>
  );

  return (
    <FormSheet visible={!!line} title="Budget line" onClose={onClose} onSave={save} busy={busy}>
      <Text style={fs.muted}>{personal ? "In a personal budget" : "Household budget"}</Text>

      <Field label="Kind" hint={correcting ? "Correcting this version: its kind can change too." : "Switch to “Correct this version” to change the kind."}>
        <View style={fs.chipRow}>
          {(
            [
              ["EXPENSE", "Spending"],
              ["INCOME", personal ? "Income" : "Contribution"],
              ["SAVINGS", "Savings"],
            ] as const
          ).map(([k, l]) => (
            <Chip key={k} label={l} on={kind === k} onPress={() => correcting && setKind(k)} />
          ))}
        </View>
      </Field>

      <Field label="Name">
        <Input value={name} onChangeText={setName} />
      </Field>

      {kind === "EXPENSE" ? (
        <Field
          label="Categories"
          hint={
            cats.length
              ? `A category can be in only one spending line at a time in ${personal ? "this person's" : "the household"} budget. A line on "Parent" covers "Parent: Child".`
              : "None: everything else. This line takes all the spending no other line covers (e.g. a personal allowance)."
          }
        >
          {catChips(cats, "Add category")}
        </Field>
      ) : kind === "SAVINGS" ? (
        <Field
          label="Saved where"
          hint={
            accountId === KEEP
              ? `Counts what's left: income − spending − account savings${personal ? " − what goes to the household" : ""}. RSUs held count here.`
              : "Pick one or more accounts (brokerage too): counts how much their balances grew over the period. Market moves count too."
          }
        >
          {accountSearch.box}
          <View style={fs.chipRow}>
            <Chip
              label="Keep (no account)"
              on={accountId === KEEP}
              onPress={() => {
                setAccountId(KEEP);
                setAccountIds([]);
              }}
            />
            {accountSearch.shown.map((a) => (
              <Chip key={a.id} label={a.name} on={accountId !== KEEP && accountIds.includes(a.id)} onPress={() => toggleAccount(a.id)} />
            ))}
          </View>
        </Field>
      ) : (
        <>
          <Field
            label="Counts only (optional)"
            hint={
              personal
                ? 'Income categories this line measures, e.g. "Income: RSU". Empty: their other income.'
                : 'Only money arriving tagged with these and naming them counts here (e.g. an RSU sale tagged "Income: RSUs"). Empty: everything else they send.'
            }
          >
            {catChips(cats.filter(isIncomeCategory), "Add income category")}
          </Field>
          {!personal && (
            <Field label="Contributor">
              <PersonChips people={financePeople(people, [personId])} value={personId} onChange={setPersonId} noneLabel="No one" />
            </Field>
          )}
        </>
      )}

      {kind !== "INCOME" ? (
        <Field
          label="Paid for by"
          hint={
            kind === "SAVINGS" && accountId === KEEP
              ? fundedBy
                ? "Keeps what's left of that income (after the household), minus the spending and savings lines it pays for."
                : "Keeps what's left of everything no other Keep line takes."
              : personal
                ? "Which income line pays for this."
                : "Which contribution line pays for this. When that line's person pays for it from their own account, it counts on that line; anyone else's goes to their default line."
          }
        >
          <View style={fs.chipRow}>
            <Chip label="Default" on={!fundedBy} onPress={() => setFundedBy("")} />
            {fundingLines
              .filter((l) => l.seriesId !== line.seriesId)
              .map((l) => (
                <Chip key={l.seriesId} label={l.person && !personal && !l.name.toLowerCase().includes(l.person.toLowerCase()) ? `${l.name} (${l.person})` : l.name} on={fundedBy === l.seriesId} onPress={() => setFundedBy(l.seriesId)} />
              ))}
            {fundedBy && !fundingLines.some((l) => l.seriesId === fundedBy) ? <Chip label={fundedBy} on onPress={() => setFundedBy("")} /> : null}
          </View>
        </Field>
      ) : cats.some(isIncomeCategory) ? (
        <Field
          label="Default line"
          hint={
            personal
              ? "Also takes their income no other line counts, and what they sent the household that isn't tagged."
              : "Also takes their money that isn't tagged: transfers into joint, and spending they paid for lines with no funding source (or no line)."
          }
        >
          <View style={fs.chipRow}>
            <Chip label="Yes, the default" on={fundingDefault} onPress={() => setFundingDefault(true)} />
            <Chip label="No" on={!fundingDefault} onPress={() => setFundingDefault(false)} />
          </View>
        </Field>
      ) : null}

      <Field label={isSpan ? "Amount for the whole stretch" : "Amount"}>
        <Input value={amount} onChangeText={(v) => setAmount(cleanAmount(v))} placeholder="0" keyboardType="decimal-pad" />
      </Field>
      <Field
        label="Per"
        hint={kind === "EXPENSE" && period === "ONCE" ? "With an end date, one amount for those dates (no monthly pacing). Without one, it belongs to the month it starts in." : undefined}
      >
        <View style={fs.chipRow}>
          {BUDGET_PERIODS.map((p) => (
            <Chip key={p} label={PER[p]} on={period === p} onPress={() => setPeriod(p)} />
          ))}
        </View>
      </Field>

      {line.id && !isSpan && (
        <Field
          label="Apply to"
          hint={
            correcting
              ? `Edits the version for ${d(versionFrom)} → ${versionTo ? d(versionTo) : "open"} in place; nothing else changes.`
              : "Sets these values for the dates below. Versions around them are trimmed or split, so other months keep their amounts."
          }
        >
          <View style={fs.chipRow}>
            <Chip label="Correct this version" on={mode === "correct"} onPress={() => setMode("correct")} />
            <Chip
              label="Change from a date"
              on={mode === "range"}
              onPress={() => {
                setMode("range");
                // The kind changes only as a correction.
                setKind(line.kind ?? "EXPENSE");
              }}
            />
          </View>
        </Field>
      )}

      {!correcting && (
        <>
          <Field label="From">
            <DateField value={start} onChange={setStart} />
          </Field>
          <Field label="Until (optional)" hint={end && end < start ? "The end is before the start." : "Blank: until the next version starts."}>
            <DateField value={end} onChange={setEnd} placeholder="Until the next version" clearable />
          </Field>
        </>
      )}

      <Field label="Why it changed (optional)">
        <Input value={label} onChangeText={setLabel} placeholder="baby arrives" />
      </Field>
      <NotesField value={notes} onChange={setNotes} placeholder="What it's for, what's included" />

      <Pressable style={ff.dangerBtn} onPress={endLine} disabled={busy}>
        <Text style={ff.dangerText}>End this budget line</Text>
      </Pressable>

      <CategorySheet
        visible={picking}
        value=""
        allowClear={false}
        onClose={() => setPicking(false)}
        onPick={(c) => {
          if (kind === "INCOME" && c && !isIncomeCategory(c)) {
            setPicking(false);
            return Alert.alert("Not an income category", "Pick one under Income (e.g. “Income: RSU”).");
          }
          if (c && !cats.includes(c)) setCats([...cats, c]);
          setPicking(false);
        }}
      />
    </FormSheet>
  );
}
