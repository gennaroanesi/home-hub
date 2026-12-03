// Edit several transactions at once (Transactions → Select → Edit N): set the
// category, spend group (or none) and whose budget they count in. Same as the
// web's bulk window: only the fields set change, each row goes through
// update_finance_transaction (which marks the category / budget MANUAL and
// copies the group's keepOutOfBudget), and failures are counted, not fatal.

import { useEffect, useMemo, useState } from "react";
import { Alert, Text, View } from "react-native";

import { callOp } from "../../lib/ops";
import { usePeople } from "../../lib/use-people";
import { HOUSEHOLD, ledgerPeople } from "../../../lib/finance/ledger";
import { NO_SPEND_GROUP } from "../../../lib/finance/tx-filter";
import { CategoryField, Field, FormSheet, forgetFinanceCategories } from "./form";
import { useSpendGroups } from "./SpendGroupField";
import { Chip, fs } from "./ui";
import { useChipSearch } from "../ChipSearch";

const KEEP = "__keep";
/** Counts in: clear the override, back to each account's own budget. */
const ACCOUNT_DEFAULT = "__account";

export function TransactionBulkModal({ ids, onClose, onSaved }: { ids: string[] | null; onClose: () => void; onSaved: (savedIds: string[]) => void }) {
  const { people } = usePeople();
  const owners = useMemo(() => ledgerPeople(people as any[]) as Array<{ id: string; name: string }>, [people]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const [groups] = useSpendGroups();
  const [category, setCategory] = useState("");
  const [group, setGroup] = useState(KEEP);
  const [ledger, setLedger] = useState(KEEP);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const groupSearch = useChipSearch(groups, (g) => g.name, (g) => g.id === group);

  useEffect(() => {
    if (!ids) return;
    setCategory("");
    setGroup(KEEP);
    setLedger(KEEP);
    setDone(0);
  }, [ids]);

  if (!ids) return null;
  const n = ids.length;

  async function save() {
    if (!ids) return;
    const base: Record<string, unknown> = {};
    if (category.trim()) base.category = category.trim();
    if (group !== KEEP) base.spendGroupId = group === NO_SPEND_GROUP ? null : group;
    if (ledger !== KEEP) base.ledger = ledger === ACCOUNT_DEFAULT ? null : ledger;
    if (!Object.keys(base).length) return onClose();
    setBusy(true);
    setDone(0);
    const failures: string[] = [];
    const saved: string[] = [];
    let created = false;
    for (const id of ids) {
      const r = await callOp("update_finance_transaction", { transactionId: id, ...base } as any); // eslint-disable-line @typescript-eslint/no-explicit-any
      if ("error" in r) failures.push(r.error);
      else {
        saved.push(id);
        if (r.result.newCategories.length) created = true;
      }
      setDone((d) => d + 1);
    }
    setBusy(false);
    if (created) forgetFinanceCategories();
    if (failures.length) Alert.alert(`${failures.length} of ${n} failed`, failures[0]);
    onSaved(saved);
  }

  return (
    <FormSheet visible={!!ids} title={`Edit ${n} transaction${n === 1 ? "" : "s"}`} onClose={onClose} onSave={save} busy={busy}>
      <Text style={fs.muted}>Only the fields you set change.{busy ? `  ${done} / ${n}…` : ""}</Text>

      <Field label="Category">
        <CategoryField value={category} onChange={setCategory} placeholder="Leave unchanged" />
      </Field>

      <Field label="Spend group" hint={group !== KEEP && group !== NO_SPEND_GROUP ? "They add up to the group's total." : undefined}>
        <View style={{ gap: 8 }}>
          {groupSearch.box}
          <View style={fs.chipRow}>
            <Chip label="Leave unchanged" on={group === KEEP} onPress={() => setGroup(KEEP)} />
            <Chip label="No group" on={group === NO_SPEND_GROUP} onPress={() => setGroup(NO_SPEND_GROUP)} />
            {groupSearch.shown.map((g) => (
              <Chip key={g.id} label={g.name} on={group === g.id} onPress={() => setGroup(g.id)} />
            ))}
          </View>
        </View>
      </Field>

      {owners.length > 0 && (
        <Field label="Counts in">
          <View style={fs.chipRow}>
            <Chip label="Leave unchanged" on={ledger === KEEP} onPress={() => setLedger(KEEP)} />
            <Chip label="Each account's own" on={ledger === ACCOUNT_DEFAULT} onPress={() => setLedger(ACCOUNT_DEFAULT)} />
            <Chip label="Household" on={ledger === HOUSEHOLD} onPress={() => setLedger(HOUSEHOLD)} />
            {owners.map((p) => (
              <Chip key={p.id} label={`${p.name}'s own`} on={ledger === p.id} onPress={() => setLedger(p.id)} />
            ))}
          </View>
        </Field>
      )}
    </FormSheet>
  );
}
