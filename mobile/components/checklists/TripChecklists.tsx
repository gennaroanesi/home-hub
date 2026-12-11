// A trip's (or event's) checklists inside its screen, like the web's
// ChecklistPanel on the trip page: each list as a card with its progress,
// tapped open to tick items in place (the shared ChecklistBody, so it
// behaves like the Checklists screen), with the same "⋯" menu. "+" makes a
// new list, blank or from a template (manage_checklist, lib/ops/checklists.ts).
// Archived lists stay on the Checklists screen.

import { useCallback, useEffect, useState } from "react";
import { ActionSheetIOS, ActivityIndicator, Alert, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";

import { getClient } from "../../lib/amplify";
import { LIVE_MODELS } from "../../../lib/live-refresh";
import { useLiveRefresh } from "../../lib/useLiveRefresh";
import { callOp } from "../../lib/ops";
import { listAllPages } from "../../../lib/list-all";
import { checklistNameFromTemplate, isArchived, progress, type Checklist, type ChecklistItem } from "../../../lib/checklist";
import { ChecklistBody, openChecklistMenu } from "./ChecklistBody";

const ACCENT = "#735f55";

export function TripChecklists({ entityType, entityId, entityName }: { entityType: "TRIP" | "EVENT"; entityId: string; entityName: string }) {
  const [lists, setLists] = useState<Checklist[]>([]);
  const [templates, setTemplates] = useState<Checklist[]>([]);
  const [items, setItems] = useState<Record<string, ChecklistItem[]>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const client = getClient();
    const [cls, tpls] = await Promise.all([
      listAllPages<Checklist>(client.models.homeChecklist, { filter: { entityId: { eq: entityId } } }),
      listAllPages<Checklist>(client.models.homeChecklist, { filter: { entityType: { eq: "TEMPLATE" } } }),
    ]);
    const mine = cls.filter((c) => c.entityType === entityType && !isArchived(c)).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name));
    const rows = await Promise.all(
      mine.map((c) => listAllPages<ChecklistItem>(client.models.homeChecklistItem, { filter: { checklistId: { eq: c.id } }, limit: 1000 }).then((r) => [c.id, r] as const)),
    );
    setLists(mine);
    setTemplates(tpls.filter((t) => !isArchived(t)).sort((a, b) => a.name.localeCompare(b.name)));
    setItems(Object.fromEntries(rows));
    setLoading(false);
  }, [entityId, entityType]);

  useEffect(() => {
    void load();
  }, [load]);
  // Ticked or added elsewhere: show it here too.
  useLiveRefresh(LIVE_MODELS.checklists, load);

  async function create(template: Checklist | null) {
    const make = async (name: string) => {
      try {
        const res = await callOp(
          "manage_checklist",
          template ? { action: "from_template", templateId: template.id, entityType, entityId, name } : { action: "create", entityType, entityId, name },
        );
        if ("error" in res) throw new Error(res.error);
        const id = res.result.checklistId;
        await load();
        if (id) setOpen(id);
      } catch (e) {
        Alert.alert("Couldn't create it", e instanceof Error ? e.message : String(e));
      }
    };
    if (template) return make(checklistNameFromTemplate(template.name));
    Alert.prompt("New checklist", `For ${entityName}`, (name) => name?.trim() && void make(name.trim()), "plain-text", "Packing");
  }

  function pickNew() {
    const options = ["Blank list", ...templates.map((t) => `From “${t.name}”`), "Cancel"];
    const run = (i: number) => {
      if (i === 0) void create(null);
      else if (i <= templates.length) void create(templates[i - 1]);
    };
    if (Platform.OS === "ios") ActionSheetIOS.showActionSheetWithOptions({ options, cancelButtonIndex: options.length - 1 }, run);
    else Alert.alert("New checklist", undefined, [...options.slice(0, -1).map((label, i) => ({ text: label, onPress: () => run(i) })), { text: "Cancel", style: "cancel" as const }]);
  }

  return (
    <View>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionLabel}>Checklists</Text>
        <Pressable onPress={pickNew} hitSlop={12}>
          <Ionicons name="add-circle-outline" size={22} color={ACCENT} />
        </Pressable>
      </View>
      {loading ? (
        <ActivityIndicator style={{ marginVertical: 8 }} />
      ) : lists.length === 0 ? (
        <Text style={styles.empty}>No checklists. Tap + for a packing list.</Text>
      ) : (
        lists.map((c) => {
          const its = items[c.id] ?? [];
          const p = progress(its);
          const isOpen = open === c.id;
          return (
            <View key={c.id} style={styles.card}>
              <Pressable onPress={() => setOpen(isOpen ? null : c.id)} style={styles.cardHeader}>
                <Ionicons name={isOpen ? "chevron-down" : "chevron-forward"} size={16} color="#999" />
                <Text style={styles.cardTitle} numberOfLines={1}>
                  {c.name}
                </Text>
                <Text style={[styles.progress, p.total > 0 && p.done === p.total && { color: "#3a7d44" }]}>
                  {p.done}/{p.total}
                </Text>
                <Pressable
                  hitSlop={10}
                  onPress={() =>
                    openChecklistMenu(c, its.length, {
                      onChanged: () => void load(),
                      onDeleted: () => void load(),
                      onOpenTemplate: (tid) => router.push(`/more/checklists/${tid}` as never),
                    })
                  }
                >
                  <Ionicons name="ellipsis-horizontal" size={18} color="#999" />
                </Pressable>
              </Pressable>
              {isOpen && (
                <ChecklistBody
                  checklistId={c.id}
                  items={its}
                  setItems={(update) => setItems((prev) => ({ ...prev, [c.id]: update(prev[c.id] ?? []) }))}
                  reload={load}
                  inset={10}
                />
              )}
            </View>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8, marginBottom: 6 },
  sectionLabel: { fontSize: 12, fontWeight: "600", color: "#888", textTransform: "uppercase", letterSpacing: 0.5 },
  empty: { color: "#888", paddingVertical: 10, textAlign: "center" },
  card: { backgroundColor: "#fff", borderRadius: 12, marginBottom: 8, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: "#e5e5e5" },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 12 },
  cardTitle: { flex: 1, fontSize: 16, fontWeight: "500", color: "#222" },
  progress: { fontSize: 13, color: "#888" },
});
