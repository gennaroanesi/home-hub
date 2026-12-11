// Cameras — doorbell events from Unifi Protect through Home Assistant, like
// the web's Home → Cameras (docs/cameras.md): rings, people, packages and
// vehicles with a snapshot and who it was, and the visitors the cameras keep
// seeing (name the UPS driver, or forget someone). Reads list_camera_events /
// list_camera_visitors; snapshots through signed links (lib/file-links.ts).
// Linking a visitor to a contact or business is on the web.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Image, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { callOp } from "../../../lib/ops";
import { fetchFileLinks } from "../../../lib/file-links";
import { ScreenHeader } from "../../../components/ScreenHeader";
import { useLinkParam } from "../../../components/useLinkParam";
import { ACCENT, Chip, DANGER, fs, type OpResultOf } from "../../../components/finance/ui";
import { CAMERA_KINDS, cameraThumbKey, type CameraKind } from "../../../../lib/cameras";
import { isHouseholdMember } from "../../../../lib/household";
import { listAllPages } from "../../../../lib/list-all";
import { getClient } from "../../../lib/amplify";
import { OptionSheet } from "../../../components/wardrobe/shared";

type CameraEvent = OpResultOf<"list_camera_events">["events"][number];
type Visitor = OpResultOf<"list_camera_visitors">["visitors"][number];

const KIND_LABEL: Record<CameraKind, string> = { RING: "Rings", PERSON: "People", PACKAGE: "Packages", VEHICLE: "Vehicles", ANIMAL: "Animals", MOTION: "Motion" };

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const dayLabel = (iso: string) => {
  const d = new Date(iso);
  if (d.toDateString() === new Date().toDateString()) return "Today";
  if (d.toDateString() === new Date(Date.now() - 86_400_000).toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
};
const whoText = (e: CameraEvent) =>
  e.who === "household" || e.who === "person" ? e.personName : e.who === "visitor" ? (e.visitorName ?? (e.visitorStatus === "FREQUENT" ? "Frequent visitor" : "Unknown")) : null;

export default function CamerasScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<"events" | "visitors">(params.tab === "visitors" ? "visitors" : "events");
  const [days, setDays] = useState(7);
  const [kinds, setKinds] = useState<CameraKind[]>([]);
  const [showUnconfirmed, setShowUnconfirmed] = useState(false);
  const [events, setEvents] = useState<CameraEvent[]>([]);
  const [visitors, setVisitors] = useState<Visitor[]>([]);
  const [frequent, setFrequent] = useState(0);
  const [links, setLinks] = useState<Record<string, string>>({});
  // Events whose small copy failed to load (none stored): their list tile shows the full picture.
  const [noThumb, setNoThumb] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<CameraEvent | null>(null);
  // People a visitor can turn out to be (household first).
  const [people, setPeople] = useState<SameAs[]>([]);
  useEffect(() => {
    listAllPages<any>(getClient().models.homePerson) // eslint-disable-line @typescript-eslint/no-explicit-any
      .then((folks) =>
        setPeople(
          folks
            .map((p) => ({ value: `p:${p.id}`, label: p.name, description: isHouseholdMember(p) ? "Household" : "Contact" }))
            .sort((a, b) => Number(b.description === "Household") - Number(a.description === "Household") || a.label.localeCompare(b.label)),
        ),
      )
      .catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    setError(null);
    const [ev, vi] = await Promise.all([callOp("list_camera_events", { days, limit: 300, unconfirmed: "show" }), callOp("list_camera_visitors", {})]);
    if ("error" in ev) return setError(ev.error);
    if ("error" in vi) return setError(vi.error);
    setEvents(ev.result.events);
    setVisitors(vi.result.visitors);
    setFrequent(vi.result.counts.frequent);
    const keys = [...new Set([...ev.result.events.flatMap((e) => (e.snapshotKey ? [cameraThumbKey(e.snapshotKey), e.snapshotKey] : [])), ...vi.result.visitors.map((v) => v.photoKey)].filter((k): k is string => !!k))];
    for (let i = 0; i < keys.length; i += 100) {
      fetchFileLinks(keys.slice(i, i + 100))
        .then((f) => setLinks((l) => ({ ...l, ...f.links })))
        .catch(() => undefined);
    }
  }, [days]);

  useEffect(() => {
    setLoading(true);
    load().finally(() => setLoading(false));
  }, [load]);

  useLinkParam("event", !loading, (id) => {
    const e = events.find((x) => x.id === id);
    if (e) setOpen(e);
  });

  const unconfirmedCount = useMemo(() => events.filter((e) => e.confirmed === false).length, [events]);
  const shown = useMemo(
    () => events.filter((e) => (!kinds.length || kinds.includes(e.kind)) && (showUnconfirmed || e.confirmed !== false)),
    [events, kinds, showUnconfirmed],
  );
  const byDay = useMemo(() => {
    const out: { day: string; rows: CameraEvent[] }[] = [];
    for (const e of shown) {
      const d = dayLabel(e.occurredAt);
      if (out[out.length - 1]?.day === d) out[out.length - 1].rows.push(e);
      else out.push({ day: d, rows: [e] });
    }
    return out;
  }, [shown]);

  const removeEvent = (e: CameraEvent) =>
    Alert.alert("Delete this event?", "Its snapshot is deleted too.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const r = await callOp("delete_camera_event", { eventId: e.id });
          if ("error" in r) return Alert.alert("Couldn't delete", r.error);
          setEvents((l) => l.filter((x) => x.id !== e.id));
          setOpen(null);
        },
      },
    ]);

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <ScreenHeader title="Cameras" />
      <View style={styles.tabs}>
        <Chip label="Events" on={tab === "events"} onPress={() => setTab("events")} />
        <Chip label={frequent ? `Visitors (${frequent} to name)` : "Visitors"} on={tab === "visitors"} onPress={() => setTab("visitors")} />
      </View>
      {loading ? (
        <View style={fs.center}>
          <ActivityIndicator />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={fs.body}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load();
                setRefreshing(false);
              }}
            />
          }
        >
          {error && <Text style={{ color: DANGER, marginBottom: 8 }}>{error}</Text>}
          {tab === "events" ? (
            <>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                {[1, 7, 30, 90].map((d) => (
                  <Chip key={d} label={d === 1 ? "24 hours" : `${d} days`} on={days === d} onPress={() => setDays(d)} />
                ))}
                {CAMERA_KINDS.map((k) => (
                  <Chip key={k} label={KIND_LABEL[k]} on={kinds.includes(k)} onPress={() => setKinds((l) => (l.includes(k) ? l.filter((x) => x !== k) : [...l, k]))} />
                ))}
                {unconfirmedCount > 0 && <Chip label={`Nothing seen (${unconfirmedCount})`} on={showUnconfirmed} onPress={() => setShowUnconfirmed((v) => !v)} />}
              </ScrollView>
              {!shown.length && <Text style={fs.empty}>Nothing yet. Events show up once Home Assistant reports them.</Text>}
              {byDay.map(({ day, rows }) => (
                <View key={day} style={{ marginBottom: 14 }}>
                  <Text style={styles.day}>{day}</Text>
                  <View style={styles.grid}>
                    {rows.map((e) => (
                      <Pressable key={e.id} style={[styles.tile, e.confirmed === false && { opacity: 0.6 }]} onPress={() => setOpen(e)}>
                        {e.snapshotKey && links[e.snapshotKey] ? (
                          <Image
                            source={{ uri: links[cameraThumbKey(e.snapshotKey)] && !noThumb.has(e.id) ? links[cameraThumbKey(e.snapshotKey)] : links[e.snapshotKey] }}
                            style={styles.thumb}
                            onError={() => setNoThumb((s) => (s.has(e.id) ? s : new Set(s).add(e.id)))}
                          />
                        ) : (
                          <View style={[styles.thumb, styles.noThumb]}>
                            <Ionicons name="videocam-outline" size={22} color="#bbb" />
                          </View>
                        )}
                        <Text style={styles.summary} numberOfLines={2}>
                          {e.summary}
                        </Text>
                        <Text style={styles.meta}>
                          {time(e.occurredAt)}
                          {whoText(e) ? ` · ${whoText(e)}` : ""}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ))}
            </>
          ) : (
            <VisitorList visitors={visitors} links={links} people={people} reload={load} />
          )}
        </ScrollView>
      )}

      <Modal visible={!!open} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setOpen(null)}>
        {open && (
          <SafeAreaView style={fs.screen}>
            <View style={styles.sheetHeader}>
              <Pressable onPress={() => setOpen(null)} hitSlop={10}>
                <Text style={{ color: ACCENT, fontSize: 16 }}>Done</Text>
              </Pressable>
              <Pressable onPress={() => removeEvent(open)} hitSlop={10}>
                <Ionicons name="trash-outline" size={22} color={DANGER} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={fs.body}>
              <Text style={styles.sheetTitle}>{open.summary}</Text>
              <Text style={styles.meta}>
                {open.cameraName} · {new Date(open.occurredAt).toLocaleString()}
                {open.notified ? " · notified" : ""}
              </Text>
              {open.snapshotKey && links[open.snapshotKey] ? (
                <Image source={{ uri: links[open.snapshotKey] }} style={styles.big} resizeMode="contain" />
              ) : (
                <Text style={fs.empty}>{open.snapshotKey ? "Loading the snapshot…" : "No snapshot for this one."}</Text>
              )}
              {open.problem ? <Text style={styles.problem}>{open.problem}</Text> : null}
              {open.confirmed === false ? <Text style={styles.problem}>Unifi saw a {open.kind.toLowerCase()}, the picture doesn't show one.</Text> : null}
              {open.labels ? <Text style={[styles.meta, { marginTop: 8 }]}>In the picture: {open.labels}</Text> : null}
              {open.who === "visitor" && open.visitorId && (
                <Pressable
                  style={styles.btn}
                  onPress={() => {
                    setOpen(null);
                    setTab("visitors");
                  }}
                >
                  <Text style={styles.btnText}>{open.visitorName ? "Visitor details" : "Name this visitor"}</Text>
                </Pressable>
              )}
            </ScrollView>
          </SafeAreaView>
        )}
      </Modal>
    </SafeAreaView>
  );
}

type SameAs = { value: string; label: string; description?: string };

function visitorLabel(v: Visitor): string {
  const last = v.lastSeenAt ? new Date(v.lastSeenAt).toLocaleDateString([], { month: "short", day: "numeric" }) : null;
  return v.name ?? `Unknown visitor${last ? ` · last ${last}` : ""}`;
}

function VisitorList({ visitors, links, people, reload }: { visitors: Visitor[]; links: Record<string, string>; people: SameAs[]; reload: () => Promise<unknown> }) {
  if (!visitors.length) return <Text style={fs.empty}>No visitors yet.</Text>;
  const groups: [string, string, Visitor[]][] = [
    ["To name", "Seen on 3 or more days in the last 30. Name them to keep them, or forget them.", visitors.filter((v) => v.status === "FREQUENT")],
    ["Named", "Kept until you forget them. Link them to a contact or business on the web.", visitors.filter((v) => v.status === "NAMED")],
    ["Seen recently", "Deleted 30 days after their last visit unless they become frequent.", visitors.filter((v) => v.status === "UNKNOWN")],
  ];
  return (
    <>
      {groups
        .filter(([, , rows]) => rows.length)
        .map(([title, note, rows]) => (
          <View key={title} style={{ marginBottom: 16 }}>
            <Text style={styles.day}>{title}</Text>
            <Text style={[styles.meta, { marginBottom: 8 }]}>{note}</Text>
            {rows.map((v) => (
              <VisitorCard
                key={v.id}
                v={v}
                photo={v.photoKey ? links[v.photoKey] : undefined}
                sameAs={[...people, ...visitors.filter((o) => o.id !== v.id).map((o) => ({ value: `v:${o.id}`, label: visitorLabel(o), description: "Visitor" }))]}
                reload={reload}
              />
            ))}
          </View>
        ))}
    </>
  );
}

function VisitorCard({ v, photo, sameAs, reload }: { v: Visitor; photo?: string; sameAs: SameAs[]; reload: () => Promise<unknown> }) {
  const [name, setName] = useState(v.name ?? "");
  const [picking, setPicking] = useState(false);
  const [notify, setNotify] = useState(v.notifyOnArrival);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    const r = await callOp("update_camera_visitor", { visitorId: v.id, name: name.trim() || null, notifyOnArrival: notify });
    setBusy(false);
    if ("error" in r) return Alert.alert("Couldn't save", r.error);
    await reload();
  };
  const forget = () =>
    Alert.alert("Forget this visitor?", "Their face data and photo are deleted; past events stay as unknown.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Forget",
        style: "destructive",
        onPress: async () => {
          setBusy(true);
          const r = await callOp("delete_camera_visitor", { visitorId: v.id });
          setBusy(false);
          if ("error" in r) return Alert.alert("Couldn't forget", r.error);
          await reload();
        },
      },
    ]);

  // The same person as another visitor (merge) or someone we know (enrolled as their face).
  const merge = (value: string) => {
    setPicking(false);
    const pick = sameAs.find((o) => o.value === value);
    if (!pick) return;
    const isPerson = value.startsWith("p:");
    Alert.alert(
      isPerson ? `This is ${pick.label}?` : `Merge into ${pick.label}?`,
      isPerson ? `Their face is added to ${pick.label}'s, so the cameras and photos recognize them, and their events become ${pick.label}'s.` : "Their faces and events move over.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Merge",
          onPress: async () => {
            setBusy(true);
            const r = isPerson
              ? await callOp("camera_visitor_is_person", { visitorId: v.id, personId: value.slice(2) })
              : await callOp("merge_camera_visitors", { visitorId: v.id, intoVisitorId: value.slice(2) });
            setBusy(false);
            if ("error" in r) return Alert.alert("Couldn't merge", r.error);
            await reload();
          },
        },
      ],
    );
  };

  return (
    <View style={styles.card}>
      {photo ? (
        <Image source={{ uri: photo }} style={styles.face} />
      ) : (
        <View style={[styles.face, styles.noThumb]}>
          <Ionicons name="person-outline" size={24} color="#bbb" />
        </View>
      )}
      <View style={{ flex: 1, gap: 6 }}>
        <Text style={styles.meta}>
          Seen on {v.daysSeen} day{v.daysSeen === 1 ? "" : "s"}
          {v.lastSeenAt ? ` · last ${new Date(v.lastSeenAt).toLocaleDateString([], { month: "short", day: "numeric" })}` : ""}
          {v.linkedName ? ` · ${v.linkedName}` : ""}
        </Text>
        <TextInput style={styles.input} placeholder="Name, e.g. UPS driver" value={name} onChangeText={setName} returnKeyType="done" />
        <View style={styles.row}>
          <Switch value={notify} onValueChange={setNotify} />
          <Text style={[styles.meta, { flex: 1 }]}>Notify when they walk up</Text>
        </View>
        <View style={[styles.row, { justifyContent: "flex-end" }]}>
          <Pressable onPress={() => setPicking(true)} disabled={busy} hitSlop={6}>
            <Text style={{ color: ACCENT, fontWeight: "600" }}>Same person as…</Text>
          </Pressable>
          <Pressable onPress={forget} disabled={busy} hitSlop={6}>
            <Text style={{ color: DANGER, fontWeight: "600" }}>Forget</Text>
          </Pressable>
          <Pressable onPress={save} disabled={busy || !name.trim()} style={[styles.btn, { marginTop: 0, opacity: busy || !name.trim() ? 0.5 : 1 }]}>
            <Text style={styles.btnText}>{v.status === "NAMED" ? "Save" : "Name"}</Text>
          </Pressable>
        </View>
      </View>
      <OptionSheet visible={picking} title="Same person as" options={sameAs} onPick={merge} onClose={() => setPicking(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingBottom: 6 },
  chips: { gap: 6, paddingBottom: 10 },
  day: { fontSize: 14, fontWeight: "700", color: "#555", marginBottom: 6 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: { width: "48.5%", backgroundColor: "#fff", borderRadius: 10, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: "#ddd", paddingBottom: 6 },
  thumb: { width: "100%", aspectRatio: 16 / 9, backgroundColor: "#f0eeec" },
  noThumb: { alignItems: "center", justifyContent: "center" },
  summary: { fontSize: 13, fontWeight: "600", paddingHorizontal: 8, paddingTop: 6 },
  meta: { fontSize: 12, color: "#888", paddingHorizontal: 0 },
  sheetHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 16, paddingVertical: 12 },
  sheetTitle: { fontSize: 20, fontWeight: "600", marginBottom: 4 },
  big: { width: "100%", aspectRatio: 16 / 9, marginTop: 12, borderRadius: 10, backgroundColor: "#000" },
  btn: { marginTop: 12, alignSelf: "flex-start", backgroundColor: ACCENT, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
  btnText: { color: "#fff", fontWeight: "600" },
  card: { flexDirection: "row", gap: 10, backgroundColor: "#fff", borderRadius: 10, padding: 10, marginBottom: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: "#ddd" },
  face: { width: 84, height: 84, borderRadius: 8, backgroundColor: "#f0eeec" },
  input: { borderWidth: StyleSheet.hairlineWidth, borderColor: "#ccc", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 15, backgroundColor: "#fafafa" },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  problem: { fontSize: 12, color: "#8a5a00", backgroundColor: "#fdf3dc", borderRadius: 8, padding: 8, marginTop: 10 },
});
