// Add a transaction by hand (Transactions → +), for accounts SimpleFIN
// doesn't sync (active accounts without a simplefinAccountId): account,
// money in or out, amount, date, description, category, contributor (money
// in), spend group and notes. Same write as the web's Add window: the row is
// created on homeFinanceTransaction (POSTED, category MANUAL), copying the
// group's keepOutOfBudget onto it, and a new category joins the tree
// (rememberCategories). Manual rows can be deleted from TransactionEditModal.

import { useEffect, useMemo, useState } from "react";
import { Alert, Text, View } from "react-native";

import { getClient } from "../../lib/amplify";
import { usePeople } from "../../lib/use-people";
import { listAccounts } from "../../../lib/finance/data";
import { normalizeCategoryName, rememberCategories } from "../../../lib/finance/category-list";
import { normalizeAmountSign, todayIso } from "../../../lib/finance/dates";
import { financePeople } from "../../../lib/finance/ledger";
import { CategoryField, DateField, Field, FormSheet, Input, PersonChips, cleanAmount, forgetFinanceCategories } from "./form";
import { SpendGroupField } from "./SpendGroupField";
import { Chip, fs } from "./ui";
import { NotesField } from "../NotesField";
import { useChipSearch } from "../ChipSearch";

type ManualAccount = { id: string; name: string };

export function TransactionAddModal({ visible, onClose, onSaved }: { visible: boolean; onClose: () => void; onSaved: () => void }) {
  const { people } = usePeople();
  const [accounts, setAccounts] = useState<ManualAccount[] | null>(null);
  const [accountId, setAccountId] = useState("");
  const [type, setType] = useState<"EXPENSE" | "INCOME">("EXPENSE");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayIso());
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [person, setPerson] = useState("");
  const [group, setGroup] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const accountSearch = useChipSearch(accounts ?? [], (a) => a.name, (a) => a.id === accountId);
  const contributors = useMemo(() => financePeople(people, [person]), [people, person]);

  useEffect(() => {
    if (!visible) return;
    setType("EXPENSE");
    setAmount("");
    setDate(todayIso());
    setDescription("");
    setCategory("");
    setPerson("");
    setGroup("");
    setNotes("");
    // Fresh each time: the accounts screen may have just added or linked one.
    let live = true;
    listAccounts(getClient())
      .then((rows) => {
        if (!live) return;
        const manual = rows.filter((a) => a.active !== false && !a.simplefinAccountId).map((a) => ({ id: a.id as string, name: (a.name as string) ?? "Account" }));
        setAccounts(manual);
        setAccountId((cur) => (manual.some((a) => a.id === cur) ? cur : (manual[0]?.id ?? "")));
      })
      .catch(() => live && setAccounts([]));
    return () => {
      live = false;
    };
  }, [visible]);

  async function save() {
    const n = parseFloat(amount);
    if (!accountId || !Number.isFinite(n) || n === 0 || !date) return Alert.alert("Account, amount and date are required");
    setBusy(true);
    try {
      const client = getClient();
      // Written straight to the model, so the group's budget switch is copied here (the op does it for edits).
      const g = group ? (await client.models.homeFinanceSpendGroup.get({ id: group }).catch(() => ({ data: null }))).data : null;
      const r = await client.models.homeFinanceTransaction.create({
        accountId,
        amount: normalizeAmountSign(n, type),
        type,
        date,
        description: description.trim() || null,
        category: normalizeCategoryName(category) || null,
        categorySource: category.trim() ? "MANUAL" : null,
        status: "POSTED",
        personId: type === "INCOME" ? person || null : null,
        personSource: type === "INCOME" && person ? "MANUAL" : null,
        spendGroupId: group || null,
        outOfBudget: g?.keepOutOfBudget === true ? true : null,
        notes: notes.trim() || null,
      });
      if (r.errors?.length) return Alert.alert("Couldn't save", r.errors[0].message);
      // A new category joins the tree, like an edit through the op.
      if (category.trim())
        void rememberCategories(client, [category])
          .then((added) => added.length && forgetFinanceCategories())
          .catch(() => undefined);
      onSaved();
    } catch (e) {
      Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const none = accounts !== null && accounts.length === 0;
  return (
    <FormSheet visible={visible} title="Add transaction" onClose={onClose} onSave={save} busy={busy} canSave={!none && !!accountId}>
      {none ? (
        <Text style={fs.muted}>
          Transactions on SimpleFIN-linked accounts come from the bank. Add a manual (unlinked) account on the Accounts screen to record cash or other activity by hand.
        </Text>
      ) : (
        <>
          <Field label="Account" hint="Only accounts that don't sync from the bank.">
            <View style={{ gap: 8 }}>
              {accountSearch.box}
              <View style={fs.chipRow}>
                {accountSearch.shown.map((a) => (
                  <Chip key={a.id} label={a.name} on={a.id === accountId} onPress={() => setAccountId(a.id)} />
                ))}
              </View>
            </View>
          </Field>
          <Field label="Type">
            <View style={fs.chipRow}>
              <Chip label="Money out" on={type === "EXPENSE"} onPress={() => setType("EXPENSE")} />
              <Chip label="Money in" on={type === "INCOME"} onPress={() => setType("INCOME")} />
            </View>
          </Field>
          <Field label="Amount">
            <Input value={amount} onChangeText={(v) => setAmount(cleanAmount(v))} placeholder="$0.00" keyboardType="decimal-pad" />
          </Field>
          <Field label="Date">
            <DateField value={date} onChange={(v) => v && setDate(v)} />
          </Field>
          <Field label="Description">
            <Input value={description} onChangeText={setDescription} placeholder="Farmers market, cash" />
          </Field>
          <Field label="Category">
            <CategoryField value={category} onChange={setCategory} />
          </Field>
          {type === "INCOME" && (
            <Field label="Contributor" hint="Who put this money in.">
              <PersonChips people={contributors} value={person} onChange={setPerson} noneLabel="No one" />
            </Field>
          )}
          <Field label="Spend group">
            <SpendGroupField value={group} onChange={setGroup} />
          </Field>
          <NotesField value={notes} onChange={setNotes} />
        </>
      )}
    </FormSheet>
  );
}
