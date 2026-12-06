// Invoices — household invoices, receipts and bills, like the web's Home →
// Invoices (listed in More, below Inventory). They arrive by email (invoices@import.cristinegennaro.com →
// invoice-processor), which reads the fields and links the one transaction
// that paid it when exactly one matches. Search and filter (status, paid,
// year; lib/finance/invoice-screen.ts), totals, and tap one to fix it, mark
// it reviewed, link / unlink its payment, open its PDF (signed link,
// components/finance/paycheck-screen-pdf.ts) or delete it
// (InvoiceDetailSheet). Each row shows its line items (the most expensive
// few when there are many, invoiceItemPreview); "Select" picks several to
// mark paid / unpaid at once (set_invoices_paid).
//
// Reads homeInvoice / homeInvoiceLink through the model client, like the
// web. Another member's private invoices aren't listed, and the Whose chips
// narrow to a person's plus the household's (lib/finance/invoice-owner.ts). No PDF upload on the phone (the web's
// ingestInvoicePdf picker): forward it to the invoices@ inbox instead.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";

import { getClient } from "../../../lib/amplify";
import { Input } from "../../../components/finance/form";
import { ACCENT, Card, Chip, DANGER, FinanceHeader, GOOD, Money, WARN, fs } from "../../../components/finance/ui";
import { callOp } from "../../../lib/ops";
import { useBack } from "../../../lib/tab-home";
import { InvoiceDetailSheet } from "../../../components/finance/invoice-screen-detail";
import { listAllPages } from "../../../../lib/list-all";
import { usePeople } from "../../../lib/use-people";
import { usePerson } from "../../../lib/use-person";
import { invoiceOwnerIds, invoiceOwnerLabel } from "../../../../lib/finance/invoice-owner";
import { fmtDate } from "../../../../lib/finance/dates";
import { useLinkParam } from "../../../components/useLinkParam";
import {
  INVOICE_INBOX,
  filterInvoices,
  invoiceCategories,
  invoiceIsPaid,
  invoiceItemPreview,
  invoiceTotals,
  invoiceYears,
  type InvoicePaidFilter,
  type InvoiceStatusFilter,
} from "../../../../lib/finance/invoice-screen";
import { useHideAmounts } from "../../../components/finance/hide-amounts";

/* eslint-disable @typescript-eslint/no-explicit-any */

const errText = (e: any) => e?.errors?.[0]?.message ?? e?.message ?? String(e);

const STATUS: Array<[InvoiceStatusFilter, string]> = [
  ["all", "Any status"],
  ["review", "Needs review"],
  ["parsed", "Reviewed"],
];
const PAID: Array<[InvoicePaidFilter, string]> = [
  ["all", "Paid or not"],
  ["unpaid", "Unpaid"],
  ["paid", "Paid"],
];

export default function Invoices() {
  useHideAmounts(); // redraw when the eye hides / shows amounts
  const [invoices, setInvoices] = useState<any[] | null>(null);
  const [linkedIds, setLinkedIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [status, setStatus] = useState<InvoiceStatusFilter>("all");
  const [paid, setPaid] = useState<InvoicePaidFilter>("all");
  const [year, setYear] = useState("all");
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState("all");
  const [openId, setOpenId] = useState<string | null>(null);
  // Opened from a link (?invoice=…, lib/deep-link.ts).
  useLinkParam("invoice", true, setOpenId);
  const { people } = usePeople();
  const me = usePerson();
  const viewerId = me.status === "found" ? me.person.id : null;
  const leave = useBack("/more");
  // Select mode: taps pick rows; the bar marks them paid / unpaid.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [marking, setMarking] = useState(false);
  const toggleSelected = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const endSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };

  const load = useCallback(async () => {
    try {
      const client = getClient();
      const [rows, links] = await Promise.all([listAllPages<any>(client.models.homeInvoice), listAllPages<any>(client.models.homeInvoiceLink)]);
      setInvoices(rows);
      setLinkedIds(new Set(links.map((l) => l.invoiceId)));
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function onRefresh() {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  const years = useMemo(() => invoiceYears(invoices ?? []), [invoices]);
  const shown = useMemo(
    () => filterInvoices(invoices ?? [], linkedIds, { status, paid, year, query, viewer: viewerId, owner }),
    [invoices, linkedIds, status, paid, year, query, viewerId, owner],
  );
  const totals = useMemo(() => invoiceTotals(shown, linkedIds), [shown, linkedIds]);
  const open = (invoices ?? []).find((i) => i.id === openId) ?? null;

  async function markSelected(paidNow: boolean) {
    setMarking(true);
    try {
      const r = await callOp("set_invoices_paid", { invoiceIds: [...selected], paid: paidNow });
      if ("error" in r) throw new Error(r.error);
      const linked = r.result.stillPaidByLink.length;
      if (linked) Alert.alert(`${linked} still paid`, "They're linked to the payment that paid them; unlink it on the invoice to mark it unpaid.");
      endSelecting();
      await load();
    } catch (e) {
      Alert.alert("Couldn't mark them", errText(e));
    } finally {
      setMarking(false);
    }
  }

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <FinanceHeader
        title="Invoices"
        onBack={leave}
        right={
          invoices?.length ? (
            <Pressable onPress={selecting ? endSelecting : () => setSelecting(true)} hitSlop={10} style={{ padding: 4 }}>
              <Text style={{ color: ACCENT, fontWeight: "600", fontSize: 15 }}>{selecting ? "Done" : "Select"}</Text>
            </Pressable>
          ) : undefined
        }
      />
      {!invoices ? (
        <View style={fs.center}>{error ? <Text style={fs.empty}>{error}</Text> : <ActivityIndicator />}</View>
      ) : (
        <ScrollView contentContainerStyle={fs.body} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />} keyboardShouldPersistTaps="handled">
          <Text style={[fs.muted, { paddingHorizontal: 4 }]}>Forward invoices and receipts to {INVOICE_INBOX}; only our own addresses are processed.</Text>
          {invoices.length === 0 ? (
            <Text style={fs.empty}>No invoices yet. Forward one to {INVOICE_INBOX}.</Text>
          ) : (
            <>
              <Input value={query} onChangeText={setQuery} placeholder="Vendor, number, notes" autoCorrect={false} clearButtonMode="while-editing" />
              <View style={fs.chipRow}>
                {STATUS.map(([k, label]) => (
                  <Chip key={k} label={label} on={status === k} onPress={() => setStatus(k)} />
                ))}
              </View>
              <View style={fs.chipRow}>
                {PAID.map(([k, label]) => (
                  <Chip key={k} label={label} on={paid === k} onPress={() => setPaid(k)} />
                ))}
              </View>
              {people.length > 1 && (
                <View style={fs.chipRow}>
                  <Chip label="Everyone's" on={owner === "all"} onPress={() => setOwner("all")} />
                  {people.map((p) => (
                    <Chip key={p.id} label={p.name} on={owner === p.id} onPress={() => setOwner(p.id)} />
                  ))}
                </View>
              )}
              {years.length > 1 && (
                <View style={fs.chipRow}>
                  <Chip label="All years" on={year === "all"} onPress={() => setYear("all")} />
                  {years.map((y) => (
                    <Chip key={y} label={y} on={year === y} onPress={() => setYear(y)} />
                  ))}
                </View>
              )}

              <View style={{ flexDirection: "row", gap: 8 }}>
                <Card style={{ flex: 1, gap: 2 }}>
                  <Text style={fs.label}>
                    {shown.length} invoice{shown.length === 1 ? "" : "s"}
                  </Text>
                  <Money value={totals.sum} cents={false} style={{ fontSize: 17, fontWeight: "600" }} />
                </Card>
                <Card style={{ flex: 1, gap: 2 }}>
                  <Text style={fs.label}>Not paid yet</Text>
                  <Money value={totals.unpaid} cents={false} style={{ fontSize: 17, fontWeight: "600" }} />
                </Card>
                <Card style={{ flex: 1, gap: 2 }}>
                  <Text style={fs.label}>Need review</Text>
                  <Text style={[{ fontSize: 17, fontWeight: "600", color: "#333" }, totals.review > 0 && { color: WARN }]}>{totals.review}</Text>
                </Card>
              </View>

              {selecting && shown.length > 0 && (
                <Pressable onPress={() => setSelected(shown.every((i) => selected.has(i.id)) ? new Set() : new Set(shown.map((i) => i.id)))} hitSlop={6} style={{ alignSelf: "flex-end" }}>
                  <Text style={{ color: ACCENT, fontWeight: "600" }}>{shown.every((i) => selected.has(i.id)) ? "Select none" : "Select all"}</Text>
                </Pressable>
              )}
              {shown.length === 0 ? (
                <Text style={fs.empty}>Nothing matches these filters.</Text>
              ) : (
                <Card style={selecting ? { marginBottom: 72 } : undefined}>
                  {shown.map((inv, i) => {
                    const isLinked = linkedIds.has(inv.id);
                    const isPaid = invoiceIsPaid(inv, linkedIds);
                    const meta = [
                      inv.issueDate ? fmtDate(inv.issueDate, { month: "short", day: "numeric", year: "numeric" }) : "no date",
                      inv.dueDate ? `due ${fmtDate(inv.dueDate, { month: "short", day: "numeric", year: "numeric" })}` : null,
                      invoiceCategories(inv).join(", ") || null,
                      invoiceOwnerIds(inv).length ? `${invoiceOwnerLabel(inv, people)}${inv.private ? " · private" : ""}` : null,
                      inv.source === "EMAIL" ? `emailed by ${inv.emailFrom ?? "?"}` : "uploaded",
                    ].filter(Boolean);
                    const preview = invoiceItemPreview(inv);
                    const picked = selected.has(inv.id);
                    return (
                      <Pressable
                        key={inv.id}
                        onPress={() => (selecting ? toggleSelected(inv.id) : setOpenId(inv.id))}
                        onLongPress={() => {
                          setSelecting(true);
                          setSelected(new Set([inv.id]));
                        }}
                        style={({ pressed }) => [{ gap: 2, paddingTop: i ? 10 : 0 }, i > 0 && { borderTopWidth: 1, borderTopColor: "#f0f0f0" }, pressed && fs.pressed]}
                      >
                        <View style={fs.rowBetween}>
                          {selecting && <Ionicons name={picked ? "checkmark-circle" : "ellipse-outline"} size={22} color={picked ? ACCENT : "#bbb"} />}
                          <Text style={[fs.textFlex, { fontWeight: "500" }]} numberOfLines={1}>
                            {inv.vendor ?? "Unknown vendor"}
                            {inv.invoiceNumber ? <Text style={fs.muted}> #{inv.invoiceNumber}</Text> : null}
                          </Text>
                          {inv.total == null ? <Text style={fs.muted}>—</Text> : <Money value={inv.total} style={{ fontWeight: "600" }} />}
                          {inv.currency && inv.currency !== "USD" ? <Text style={fs.muted}>{inv.currency}</Text> : null}
                        </View>
                        <View style={[fs.rowBetween, { alignItems: "flex-start" }]}>
                          <Text style={[fs.muted, { flex: 1 }]} numberOfLines={2}>
                            {meta.join(" · ")}
                          </Text>
                          <Text style={[fs.muted, { fontWeight: "600" }, isPaid && { color: GOOD }]}>{isPaid ? (isLinked ? "paid · linked" : "paid") : "unpaid"}</Text>
                        </View>
                        {preview.items.length > 0 && (
                          <View style={{ gap: 1, paddingLeft: 8, borderLeftWidth: 2, borderLeftColor: "#eee", marginTop: 2 }}>
                            {preview.items.map((it, k) => (
                              <View key={k} style={fs.rowBetween}>
                                <Text style={[fs.muted, { flex: 1, color: "#555" }]} numberOfLines={1}>
                                  {it.qty != null && it.qty !== 1 ? `${it.qty} × ` : ""}
                                  {it.description}
                                  {it.category ? <Text style={fs.muted}> · {it.category}</Text> : null}
                                </Text>
                                {it.amount != null && <Money value={it.amount} style={fs.muted} />}
                              </View>
                            ))}
                            {preview.more > 0 && <Text style={fs.muted}>… and {preview.more} more</Text>}
                          </View>
                        )}
                        {inv.parseStatus === "ERROR" && <Text style={[fs.muted, { color: DANGER }]}>Couldn&apos;t read it{inv.parseError ? `: ${inv.parseError}` : ""}</Text>}
                        {inv.parseStatus === "NEEDS_REVIEW" && <Text style={[fs.muted, { color: WARN }]}>Needs review{inv.parseError ? `: ${inv.parseError}` : ""}</Text>}
                      </Pressable>
                    );
                  })}
                </Card>
              )}
            </>
          )}
        </ScrollView>
      )}
      {selecting && (
        <View style={{ position: "absolute", left: 16, right: 16, bottom: 24, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "#fff", borderRadius: 14, padding: 10, shadowColor: "#000", shadowOpacity: 0.12, shadowRadius: 10, shadowOffset: { width: 0, height: 2 }, elevation: 4 }}>
          <Text style={[fs.muted, { flex: 1, paddingLeft: 6 }]}>{selected.size ? `${selected.size} selected` : "Tap invoices to select"}</Text>
          <Pressable
            onPress={() => markSelected(false)}
            disabled={!selected.size || marking}
            style={({ pressed }) => [{ borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: ACCENT }, (!selected.size || marking) && { opacity: 0.4 }, pressed && fs.pressed]}
          >
            <Text style={{ color: ACCENT, fontWeight: "600" }}>Unpaid</Text>
          </Pressable>
          <Pressable
            onPress={() => markSelected(true)}
            disabled={!selected.size || marking}
            style={({ pressed }) => [{ backgroundColor: ACCENT, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10 }, (!selected.size || marking) && { opacity: 0.4 }, pressed && fs.pressed]}
          >
            {marking ? <ActivityIndicator color="#fff" /> : <Text style={{ color: "#fff", fontWeight: "600" }}>Mark paid {selected.size || ""}</Text>}
          </Pressable>
        </View>
      )}
      <InvoiceDetailSheet invoice={open} onClose={() => setOpenId(null)} onChanged={() => void load()} />
    </SafeAreaView>
  );
}
