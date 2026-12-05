// Import a bank / card CSV export into an account SimpleFIN doesn't sync
// (import_finance_transactions), like the web's ImportCsvModal: pick the
// file (Files, iCloud Drive, a mail attachment saved there), check the
// preview, import.

import { useEffect, useState } from "react";
import { Alert, Pressable, Switch, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as DocumentPicker from "expo-document-picker";

import { callOp } from "../../lib/ops";
import { ACCENT, Chip, DANGER, Money, fs, useFinanceAccounts, type OpResultOf } from "./ui";
import { Field, FormSheet, ff } from "./form";
import { CSV_FORMATS } from "../../../lib/finance/csv-import";

type Preview = OpResultOf<"import_finance_transactions">;
const AUTO = "auto";

export function ImportCsvSheet({ visible, onClose, accountId: initialAccount, onImported }: { visible: boolean; onClose: () => void; accountId?: string | null; onImported?: () => void }) {
  const accounts = useFinanceAccounts();
  const importable = accounts.filter((a) => !a.synced && a.active);
  const [accountId, setAccountId] = useState("");
  const [format, setFormat] = useState(AUTO);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [setBalance, setSetBalance] = useState(true);

  useEffect(() => {
    if (!visible) return;
    setAccountId(initialAccount && importable.some((a) => a.id === initialAccount) ? initialAccount : importable.length === 1 ? importable[0].id : "");
    setFormat(AUTO);
    setFile(null);
    setPreview(null);
    setError(null);
    setSetBalance(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  async function run(dryRun: boolean, text = file?.text, acct = accountId, fmt = format) {
    if (!text || !acct) return;
    setBusy(true);
    setError(null);
    const r = await callOp("import_finance_transactions", { accountId: acct, csv: text, dryRun, setBalance: dryRun || setBalance, ...(fmt !== AUTO ? { format: fmt } : {}) });
    setBusy(false);
    if ("error" in r) {
      setError(r.error);
      setPreview(null);
      return;
    }
    if (dryRun) {
      setPreview(r.result);
      return;
    }
    const linked = r.result.linked.length;
    Alert.alert(
      r.result.created ? `Imported ${r.result.created} into ${r.result.account}` : `${r.result.account} balance updated`,
      [r.result.duplicates ? `${r.result.duplicates} already there` : "", linked ? `${linked} linked to scheduled bills` : "", r.result.balance ? `Balance ${r.result.balance.after.toFixed(2)}` : ""].filter(Boolean).join("\n") || undefined,
    );
    onImported?.();
    onClose();
  }

  async function pick() {
    const res = await DocumentPicker.getDocumentAsync({ type: ["text/csv", "text/comma-separated-values", "text/plain", "public.comma-separated-values-text", "*/*"], copyToCacheDirectory: true });
    if (res.canceled || !res.assets?.[0]) return;
    const asset = res.assets[0];
    try {
      const text = await (await fetch(asset.uri)).text();
      setFile({ name: asset.name, text });
      void run(true, text);
    } catch (e) {
      setError(`Couldn't read the file: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const balanceChanges = setBalance && !!preview?.balance && Math.abs(preview.balance.after - preview.balance.before) >= 0.005;
  const uncategorized = preview?.rows.filter((r) => !r.category).length ?? 0;
  const canImport = !!preview && !busy && (preview.created > 0 || balanceChanges);

  return (
    <FormSheet visible={visible} title="Import transactions" onClose={onClose} onSave={() => void run(false)} busy={busy && !!preview} canSave={canImport} saveLabel={preview && preview.created === 0 && balanceChanges ? "Set balance" : "Import"}>
      <Text style={[ff.hint, { marginBottom: 12 }]}>
        For accounts SimpleFIN doesn&apos;t reach. Download the activity export from the bank or card site (on H-E-B: Activity → Export, CSV), save it to Files, and pick it here. Rows already in the account are skipped.
      </Text>
      <Field label="Account" hint={importable.length === 0 ? "Every account syncs from SimpleFIN. Add a manual account first." : "Accounts synced from SimpleFIN aren't listed."}>
        <View style={fs.chipRow}>
          {importable.map((a) => (
            <Chip
              key={a.id}
              label={a.name}
              on={accountId === a.id}
              onPress={() => {
                setAccountId(a.id);
                void run(true, file?.text, a.id);
              }}
            />
          ))}
        </View>
      </Field>
      <Field label="File">
        <Pressable onPress={() => void pick()} style={{ flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderStyle: "dashed", borderColor: "#ccc", borderRadius: 10, padding: 14 }}>
          <Ionicons name="document-text-outline" size={22} color={ACCENT} />
          <Text style={{ fontSize: 15, fontWeight: "500", flex: 1 }} numberOfLines={1}>
            {file ? file.name : "Choose a CSV file"}
          </Text>
          {file && <Text style={ff.hint}>change</Text>}
        </Pressable>
      </Field>
      <Field label="Format" hint="Detected from the file's column names. Change it if the amounts' signs look backwards.">
        <View style={fs.chipRow}>
          {[AUTO, ...CSV_FORMATS].map((f) => (
            <Chip
              key={f}
              label={f === AUTO ? "Detect" : f}
              on={format === f}
              onPress={() => {
                setFormat(f);
                void run(true, file?.text, accountId, f);
              }}
            />
          ))}
        </View>
      </Field>

      {error && <Text style={{ color: DANGER, marginBottom: 8 }}>{error}</Text>}
      {busy && <Text style={ff.hint}>Reading…</Text>}
      {preview && !busy && (
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 14 }}>
            <Text style={{ fontWeight: "600" }}>{preview.format}</Text> · {preview.parsed} rows{preview.from ? ` from ${preview.from} to ${preview.to}` : ""} · <Text style={{ fontWeight: "600" }}>{preview.created} new</Text>
            {preview.duplicates ? ` · ${preview.duplicates} already there` : ""}
            {preview.skipped ? ` · ${preview.skipped} unreadable lines skipped` : ""}
            {uncategorized ? ` · ${uncategorized} without a category (they'll be in Review)` : ""}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Switch value={setBalance} onValueChange={setSetBalance} />
            <Text style={{ flex: 1, fontSize: 14 }}>Set the balance from the transactions</Text>
          </View>
          {setBalance && preview.balance && (
            <Text style={ff.hint}>
              <Money value={preview.balance.before} /> → <Money value={preview.balance.after} /> · a running total of every row; right when your exports go back to when the account was opened.
            </Text>
          )}
          {preview.rows.map((r, i) => (
            <View key={i} style={{ flexDirection: "row", gap: 8, paddingVertical: 6, borderTopWidth: 1, borderTopColor: "#eee" }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 14 }} numberOfLines={1}>
                  {r.description}
                </Text>
                <Text style={ff.hint}>
                  {r.date} · {r.category ?? "no category"}
                </Text>
              </View>
              <Money value={r.amount} />
            </View>
          ))}
          {preview.created > preview.rows.length && <Text style={ff.hint}>Showing the first {preview.rows.length}.</Text>}
        </View>
      )}
    </FormSheet>
  );
}
