// Wardrobe — the native twin of /wardrobe. Per-person closets (household
// members), with four tabs:
//   - Closet: items with photos, search and category / status / look chips;
//     tap to edit, + to add (photos via the camera or library).
//   - Looks: saved looks; Wore it today, Edit, + for a new one.
//   - Suggest: the outfit suggester; save a suggestion as a look.
//   - Trips: the person's trips → trip looks (trip/[tripId].tsx).
// The gear opens Closet settings (categories, style brief, fit, try-on
// reference photos). Try-on generation stays on the web; saved try-on
// images show on looks.

import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { filterCloset, itemIdsInLooks, type ClosetFilter } from "../../../../../lib/wardrobe";
import { bulkChangesLabel, type BulkChanges } from "../../../../../lib/wardrobe-bulk";
import { callOp } from "../../../../lib/ops";
import { BulkEditModal } from "../../../../components/wardrobe/BulkEditModal";
import {
  ACCENT,
  Chip,
  logWornToday,
  useToast,
  wardrobeStyles as ws,
  type WardrobeItem,
  type WardrobeLook,
} from "../../../../components/wardrobe/shared";
import { usePersonWardrobe, useWardrobe } from "../../../../components/wardrobe/use-wardrobe";
import { ClosetView } from "../../../../components/wardrobe/ClosetView";
import { LooksView } from "../../../../components/wardrobe/LooksView";
import { SuggestView } from "../../../../components/wardrobe/SuggestView";
import { TripsView } from "../../../../components/wardrobe/TripsView";
import { ItemFormModal } from "../../../../components/wardrobe/ItemFormModal";
import { LookFormModal, type LookDraft } from "../../../../components/wardrobe/LookFormModal";
import { ProfileFormModal } from "../../../../components/wardrobe/ProfileFormModal";
import { useLinkParam } from "../../../../components/useLinkParam";

type Tab = "CLOSET" | "LOOKS" | "SUGGEST" | "TRIPS";

const EMPTY_FILTER: ClosetFilter = { category: "", status: "OWNED", inLook: "", search: "" };

export default function Wardrobe() {
  const data = useWardrobe();
  const [toastNode, toast] = useToast();
  const [personId, setPersonId] = useState("");
  // ?tab=looks|suggest|trips opens that tab (the More menu links straight to it).
  // ?person=<id> (a shared /wardrobe/<person>/… link) opens that person's closet.
  const params = useLocalSearchParams<{ tab?: string; person?: string }>();
  const paramTab = (["CLOSET", "LOOKS", "SUGGEST", "TRIPS"] as const).find((t) => t === params.tab?.toUpperCase());
  const [tab, setTab] = useState<Tab>(paramTab ?? "CLOSET");
  useEffect(() => {
    if (paramTab) setTab(paramTab);
  }, [paramTab]);
  const [filter, setFilter] = useState<ClosetFilter>(EMPTY_FILTER);
  const [refreshing, setRefreshing] = useState(false);

  const [itemModal, setItemModal] = useState<{ editing: WardrobeItem | null } | null>(null);
  const [lookModal, setLookModal] = useState<{ editing: WardrobeLook | null; draft: LookDraft | null } | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);

  // Opened from a link (?item=…, lib/deep-link.ts): that item, in its owner's closet.
  useLinkParam("item", data.items.length > 0, (id) => {
    const it = data.items.find((i) => i.id === id);
    if (!it) return;
    if (it.ownerPersonId) setPersonId(it.ownerPersonId);
    setTab("CLOSET");
    setItemModal({ editing: it });
  });

  useEffect(() => {
    if (params.person) setPersonId(params.person);
  }, [params.person]);

  // Start on the signed-in person, else the first member.
  useEffect(() => {
    if (personId || data.loading) return;
    const known = data.meId && data.people.some((p) => p.id === data.meId);
    setPersonId((known ? data.meId : data.people[0]?.id) ?? "");
  }, [personId, data.loading, data.meId, data.people]);

  const person = data.people.find((p) => p.id === personId) ?? null;
  const { profile, mine, myLooks, categories } = usePersonWardrobe(data, personId);

  // Picking pieces to edit (move, status, season…) or delete together.
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const shownIds = useMemo(() => filterCloset(mine, filter, itemIdsInLooks(myLooks)).map((i) => i.id), [mine, filter, myLooks]);
  const toggle = (id: string) =>
    setSelected((cur) => {
      const n = new Set(cur ?? []);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  function stopSelecting() {
    setSelected(null);
    setBulkOpen(false);
  }
  async function applyBulk(changes: BulkChanges) {
    if (!person || !selected?.size) return;
    setBulkBusy(true);
    try {
      const r = await callOp("update_wardrobe_items", { personId: person.id, itemIds: [...selected], changes });
      if ("error" in r) throw new Error(r.error);
      toast({ title: `Updated ${r.result.updated} piece${r.result.updated === 1 ? "" : "s"}`, detail: bulkChangesLabel(changes) });
      stopSelecting();
      void data.reload();
    } catch (err: any) {
      Alert.alert("Couldn't update them", err?.message ?? String(err));
    } finally {
      setBulkBusy(false);
    }
  }
  function deleteSelected() {
    const n = selected?.size ?? 0;
    if (!n) return;
    Alert.alert(`Delete ${n} piece${n === 1 ? "" : "s"}?`, "Their photos are deleted too. Looks and trip plans keep their other pieces.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          setBulkBusy(true);
          try {
            const r = await callOp("delete_wardrobe_items", { itemIds: [...(selected ?? [])] });
            if ("error" in r) throw new Error(r.error);
            toast({ title: `Deleted ${r.result.deleted} piece${r.result.deleted === 1 ? "" : "s"}` });
            stopSelecting();
            void data.reload();
          } catch (err: any) {
            Alert.alert("Couldn't delete them", err?.message ?? String(err));
          } finally {
            setBulkBusy(false);
          }
        },
      },
    ]);
  }

  function pickPerson(id: string) {
    stopSelecting();
    setPersonId(id);
    setFilter((f) => ({ ...f, category: "", inLook: "" }));
  }

  async function onRefresh() {
    setRefreshing(true);
    try {
      await data.reload();
    } finally {
      setRefreshing(false);
    }
  }

  async function wear(itemIds: string[], lookId?: string | null) {
    try {
      await logWornToday(personId, itemIds, lookId);
      toast({ title: "Logged as worn today" });
      void data.reload();
    } catch (err: any) {
      Alert.alert("Couldn't log it", err?.message ?? String(err));
    }
  }

  const canAdd = !!person && (tab === "CLOSET" || tab === "LOOKS");

  return (
    <SafeAreaView style={ws.screen} edges={["top"]}>
      <View style={ws.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} style={ws.backBtn}>
          <Ionicons name="chevron-back" size={28} color={ACCENT} />
        </Pressable>
        <Text style={ws.heading}>Wardrobe</Text>
        {person && (
          <Pressable onPress={() => setProfileOpen(true)} hitSlop={10} style={ws.iconBtn} accessibilityLabel="Closet settings">
            <Ionicons name="settings-outline" size={22} color={ACCENT} />
          </Pressable>
        )}
        {canAdd && (
          <Pressable
            onPress={() => (tab === "LOOKS" ? setLookModal({ editing: null, draft: null }) : setItemModal({ editing: null }))}
            hitSlop={10}
            style={ws.iconBtn}
            accessibilityLabel={tab === "LOOKS" ? "New look" : "Add item"}
          >
            <Ionicons name="add" size={28} color={ACCENT} />
          </Pressable>
        )}
      </View>
      {toastNode}

      {data.people.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.peopleScroll} contentContainerStyle={styles.people}>
          {data.people.map((p) => (
            <Chip key={p.id} on={p.id === personId} onPress={() => pickPerson(p.id)} label={`${p.emoji ? `${p.emoji} ` : ""}${p.name}`} />
          ))}
        </ScrollView>
      )}

      <View style={ws.tabs}>
        {(
          [
            ["CLOSET", "Closet"],
            ["LOOKS", `Looks${myLooks.length ? ` ${myLooks.length}` : ""}`],
            ["SUGGEST", "Suggest"],
            ["TRIPS", "Trips"],
          ] as const
        ).map(([k, label]) => (
          <Pressable key={k} onPress={() => setTab(k)} style={[ws.tab, tab === k && ws.tabOn]}>
            <Text style={[ws.tabText, tab === k && ws.tabTextOn]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      {data.loading ? (
        <View style={ws.center}>
          <ActivityIndicator />
        </View>
      ) : !person ? (
        <Text style={ws.empty}>{data.error ? `Couldn't load the wardrobe: ${data.error}` : "No household members found."}</Text>
      ) : (
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        >
          {tab === "CLOSET" ? (
            <ClosetView
              items={mine}
              looks={myLooks}
              categories={categories}
              filter={filter}
              onFilter={setFilter}
              onOpen={(it) => (selected ? toggle(it.id) : setItemModal({ editing: it }))}
              selected={selected}
              onSelect={() => setSelected(new Set())}
            />
          ) : tab === "LOOKS" ? (
            <LooksView
              looks={myLooks}
              byId={data.byId}
              onOpenItem={(it) => setItemModal({ editing: it })}
              onEdit={(l) => setLookModal({ editing: l, draft: null })}
              onWear={(l) => void wear((l.itemIds ?? []).filter((x): x is string => !!x), l.id)}
            />
          ) : tab === "SUGGEST" ? (
            <SuggestView
              key={personId}
              personId={personId}
              personName={person.name}
              byId={data.byId}
              onOpenItem={(it) => setItemModal({ editing: it })}
              onSave={(draft) => setLookModal({ editing: null, draft })}
              onWear={(ids) => void wear(ids)}
            />
          ) : (
            <TripsView personId={personId} personName={person.name} />
          )}
        </ScrollView>
      )}

      {selected && tab === "CLOSET" && (
        <View style={styles.selectBar}>
          <Text style={styles.selectCount}>{selected.size} selected</Text>
          <Pressable onPress={() => setSelected(new Set(selected.size === shownIds.length ? [] : shownIds))} hitSlop={8}>
            <Text style={styles.selectAction}>{selected.size === shownIds.length && shownIds.length ? "None" : `All ${shownIds.length}`}</Text>
          </Pressable>
          <View style={{ flex: 1 }} />
          <Pressable onPress={() => setBulkOpen(true)} disabled={!selected.size || bulkBusy} hitSlop={8}>
            <Text style={[styles.selectAction, !selected.size && { opacity: 0.4 }]}>Edit</Text>
          </Pressable>
          <Pressable onPress={deleteSelected} disabled={!selected.size || bulkBusy} hitSlop={8}>
            {bulkBusy && !bulkOpen ? <ActivityIndicator /> : <Text style={[styles.selectAction, { color: "#c44" }, !selected.size && { opacity: 0.4 }]}>Delete</Text>}
          </Pressable>
          <Pressable onPress={stopSelecting} hitSlop={8}>
            <Text style={[styles.selectAction, { color: "#888" }]}>Done</Text>
          </Pressable>
        </View>
      )}

      {person && (
        <>
          <BulkEditModal
            visible={bulkOpen}
            count={selected?.size ?? 0}
            categories={categories}
            saving={bulkBusy}
            onClose={() => setBulkOpen(false)}
            onApply={(c) => void applyBulk(c)}
          />
          <ItemFormModal
            visible={!!itemModal}
            editing={itemModal?.editing ?? null}
            ownerPersonId={person.id}
            categories={categories}
            defaultCategory={filter.category || undefined}
            defaultStatus={filter.status && filter.status !== "OWNED" ? filter.status : undefined}
            onClose={() => setItemModal(null)}
            onSaved={(msg) => {
              toast({ title: msg });
              void data.reload();
            }}
          />
          <LookFormModal
            visible={!!lookModal}
            editing={lookModal?.editing ?? null}
            draft={lookModal?.draft ?? null}
            ownerPersonId={person.id}
            items={mine}
            categories={categories}
            nextSortOrder={(myLooks[myLooks.length - 1]?.sortOrder ?? myLooks.length) + 1}
            onClose={() => setLookModal(null)}
            onSaved={(saved) => {
              toast({ title: saved ? "Look saved" : "Look deleted" });
              void data.reload();
            }}
          />
          <ProfileFormModal
            visible={profileOpen}
            personId={person.id}
            personName={person.name}
            profile={profile}
            categories={categories}
            onClose={() => setProfileOpen(false)}
            onSaved={() => {
              toast({ title: "Closet settings saved" });
              void data.reload();
            }}
          />
        </>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  // flexGrow/flexShrink 0: otherwise the closet's ScrollView below squeezes this row and clips the chips.
  peopleScroll: { flexGrow: 0, flexShrink: 0 },
  people: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingBottom: 10 },
  body: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 60 },
  selectBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: "#fff",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#ddd",
  },
  selectCount: { fontSize: 14, fontWeight: "600", color: "#222" },
  selectAction: { fontSize: 15, fontWeight: "600", color: ACCENT },
});
