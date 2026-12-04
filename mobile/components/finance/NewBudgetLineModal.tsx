// A new budget line from the phone, any kind the web makes: spending
// (categories; a new one or a sub-category "Baby: Furniture" is allowed),
// a contribution (household: who puts in) / income (a personal budget),
// optionally counting only some income categories, or savings into an
// account (or Keep: what's left). Then an amount and how it repeats. "For
// these dates" is a one-off spending line with an end date: one amount for
// that stretch, no monthly pacing (lib/finance/budget.ts isSpanLine). Saves
// through save_finance_budget into the ledger being looked at.

import { useEffect, useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { callOp } from "../../lib/ops";
import { usePeople } from "../../lib/use-people";
import { useChipSearch } from "../ChipSearch";
import { isIncomeCategory } from "../../../lib/finance/categories";
import { financePeople } from "../../../lib/finance/ledger";
import { DateField, Field, FormSheet, Input, CategorySheet, PersonChips, cleanAmount, forgetFinanceCategories } from "./form";
import { ACCENT, Chip, fs, useFinanceAccounts } from "./ui";

type Kind = "EXPENSE" | "INCOME" | "SAVINGS";
/** A savings line with no account: what's kept (RSUs held, cash left over). */
const KEEP = "__keep__";

type How = "MONTHLY" | "QUARTERLY" | "SEMIANNUALLY" | "ANNUALLY" | "ONCE" | "SPAN";
const HOWS: Array<{ key: How; label: string }> = [
  { key: "SPAN", label: "For these dates" },
  { key: "MONTHLY", label: "Monthly" },
  { key: "QUARTERLY", label: "Quarterly" },
  { key: "SEMIANNUALLY", label: "Half-yearly" },
  { key: "ANNUALLY", label: "Yearly" },
  { key: "ONCE", label: "One-off (a month)" },
];

export function NewBudgetLineModal({
  visible,
  ledger,
  ledgerName,
  from,
  today,
  onClose,
  onSaved,
}: {
  visible: boolean;
  /** household or a person id; "all" saves into the household. */
  ledger: string;
  ledgerName: string;
  /** Default start for repeating lines (no earlier than this month). */
  from: string;
  today: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { people } = usePeople();
  const accounts = useFinanceAccounts();
  const [kind, setKind] = useState<Kind>("EXPENSE");
  const [personId, setPersonId] = useState("");
  // SAVINGS: KEEP for a Keep line, else "" with the accounts in accountIds.
  const [accountId, setAccountId] = useState("");
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const toggleAccount = (id: string) => {
    setAccountId("");
    setAccountIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  };
  const [name, setName] = useState("");
  const [cats, setCats] = useState<string[]>([]);
  const [amount, setAmount] = useState("");
  const [how, setHow] = useState<How>("SPAN");
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState("");
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setKind("EXPENSE");
    setPersonId("");
    setAccountId("");
    setName("");
    setCats([]);
    setAmount("");
    setHow("SPAN");
    setStart(today);
    setEnd("");
  }, [visible, today]);

  const personal = ledger !== "all" && ledger !== "household";
  const span = kind === "EXPENSE" && how === "SPAN";
  const n = Number(amount);
  const cashAccounts = accounts.filter((a) => a.active && !a.invested);
  const accountSearch = useChipSearch(cashAccounts, (a) => a.name, (a) => accountIds.includes(a.id));
  // Spending with no categories = "everything else" (needs a name): what no other line covers.
  const named = kind === "EXPENSE" ? cats.length === 1 || !!name.trim() : kind === "SAVINGS" ? accountId === KEEP || accountIds.length > 0 : personal || !!personId || !!name.trim();
  const canSave = named && n > 0 && !!start && (!span || (!!end && end >= start));

  function pickKind(k: Kind) {
    setKind(k);
    setCats([]);
    // Spending starts as a stretch of dates; contributions and savings repeat monthly.
    pickHow(k === "EXPENSE" ? "SPAN" : "MONTHLY");
  }

  function pickHow(h: How) {
    setHow(h);
    // Repeating lines start on a month's 1st by default; a stretch from today.
    setStart(h === "SPAN" ? today : from);
  }

  async function save() {
    if (!canSave) return;
    setBusy(true);
    const r = await callOp("save_finance_budget", {
      kind,
      name: name.trim() || (kind === "EXPENSE" && cats.length === 1 ? cats[0] : undefined),
      ...(kind === "EXPENSE"
        ? { categories: cats }
        : kind === "SAVINGS"
          ? { accountIds: accountId === KEEP ? [] : accountIds }
          : { categories: cats.filter(isIncomeCategory), ...(personal ? {} : { personId: personId || undefined }) }),
      amount: n,
      period: how === "SPAN" ? "ONCE" : how,
      effectiveFrom: start,
      ...(end ? { effectiveTo: end } : {}),
      ledger: ledger === "all" ? "household" : ledger,
    });
    setBusy(false);
    if ("error" in r) return Alert.alert("Couldn't save", r.error);
    forgetFinanceCategories();
    onSaved();
  }

  return (
    <FormSheet visible={visible} title="New budget line" onClose={onClose} onSave={save} busy={busy} canSave={canSave}>
      <Text style={fs.muted}>In the {ledger === "all" ? "household" : ledgerName === "Household" ? "household" : `${ledgerName}'s`} budget.</Text>
      <Field label="Kind">
        <View style={fs.chipRow}>
          <Chip label="Spending" on={kind === "EXPENSE"} onPress={() => pickKind("EXPENSE")} />
          <Chip label={personal ? "Income" : "Contribution"} on={kind === "INCOME"} onPress={() => pickKind("INCOME")} />
          <Chip label="Savings" on={kind === "SAVINGS"} onPress={() => pickKind("SAVINGS")} />
        </View>
      </Field>
      {kind === "SAVINGS" && (
        <Field
          label="Saved where"
          hint={accountId === KEEP ? `Counts what's left: income − spending − account savings${personal ? " − what goes to the household" : ""}. RSUs held count here.` : "Pick one or more accounts (brokerage too): counts how much their balances grew over the period. Market moves count too."}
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
      )}
      {kind === "INCOME" && !personal && (
        <Field label="Contributor">
          <PersonChips people={financePeople(people, [personId])} value={personId} onChange={setPersonId} noneLabel="No one" />
        </Field>
      )}
      {kind !== "SAVINGS" && (
      <Field
        label={kind === "INCOME" ? "Counts only (optional)" : "Categories"}
        hint={
          kind === "INCOME"
            ? 'Income categories this line measures, e.g. "Income: RSU". Empty: everything else.'
            : 'A sub-category is "Parent: Child" (Baby: Furniture); a line on the parent covers them all. None = everything no other line covers (an allowance).'
        }
      >
        <View style={fs.chipRow}>
          {cats.map((c) => (
            <Chip key={c} label={`${c} ✕`} on onPress={() => setCats(cats.filter((x) => x !== c))} />
          ))}
          <Pressable onPress={() => setPicking(true)} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 6 }} hitSlop={6}>
            <Ionicons name="add" size={16} color={ACCENT} />
            <Text style={{ color: ACCENT }}>{kind === "INCOME" ? "Add income category" : "Add category"}</Text>
          </Pressable>
        </View>
      </Field>
      )}
      <Field label="Name">
        <Input
          value={name}
          onChangeText={setName}
          placeholder={kind === "INCOME" ? (personal ? "My pay" : "Their contribution") : kind === "SAVINGS" ? "Joint savings" : cats.length === 1 ? cats[0] : "Baby furniture"}
        />
      </Field>
      <Field label={span ? "Amount for the whole stretch" : "Amount"}>
        <Input value={amount} onChangeText={(v) => setAmount(cleanAmount(v))} placeholder="0" keyboardType="decimal-pad" />
      </Field>
      <Field
        label="How"
        hint={
          span
            ? "One amount for these dates: everything spent between them counts, no monthly pacing."
            : how === "ONCE"
              ? "Counts only in the month it starts."
              : "Per period, from the start date on."
        }
      >
        <View style={fs.chipRow}>
          {HOWS.filter((h) => kind === "EXPENSE" || h.key !== "SPAN").map((h) => (
            <Chip key={h.key} label={h.label} on={how === h.key} onPress={() => pickHow(h.key)} />
          ))}
        </View>
      </Field>
      <Field label="Starts on">
        <DateField value={start} onChange={setStart} />
      </Field>
      <Field label={span ? "Until" : "Until (optional)"} hint={span && end && end < start ? "The end is before the start." : undefined}>
        <DateField value={end} onChange={setEnd} placeholder={span ? "Pick the last day" : "Open-ended"} clearable />
      </Field>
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
