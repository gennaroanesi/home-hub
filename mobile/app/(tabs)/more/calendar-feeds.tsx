// Calendar feeds, the native twin of /admin/calendar-feeds: the external
// calendars (homeCalendarFeed) the ics-sync Lambda pulls every 15 minutes,
// with their sync status, last error and event count. Pause / resume, edit
// (name, URL, colour, whose events, where they're used), delete, Sync now,
// and for two-way (iCloud CalDAV) feeds "Add them here" (writeNewEvents) and
// Disconnect. "Make two-way (iCloud)" is ICloudConnectModal. The rules are
// lib/calendar-feeds.ts, shared with the web page.

import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";

import { getClient } from "../../../lib/amplify";
import { ICloudConnectModal } from "../../../components/ICloudConnectModal";
import { ACCENT, formStyles } from "../../../components/person-form-styles";
import { HeaderButton, fs, DANGER, GOOD } from "../../../components/finance/ui";
import { ScreenHeader } from "../../../components/ScreenHeader";
import { listAllPages } from "../../../../lib/list-all";
import { householdMembers } from "../../../../lib/household";
import {
  FEED_USES,
  FEED_USE_LABELS,
  canLinkToICloud,
  describeFeedSync,
  feedOwnerFields,
  feedOwnerLabel,
  feedOwnerValue,
  feedUsesOf,
  isTwoWayFeed,
  otherWriteNewFeeds,
  type FeedUse,
} from "../../../../lib/calendar-feeds";
import type { Schema } from "../../../../amplify/data/resource";

type Feed = Schema["homeCalendarFeed"]["type"];
type Person = Schema["homePerson"]["type"];

const DEFAULT_COLOR = "#8B5CF6";
const SWATCHES = ["#8B5CF6", "#3B82F6", "#0EA5E9", "#10B981", "#84CC16", "#F59E0B", "#F97316", "#EF4444", "#EC4899", "#6B7280"];

function lastSync(iso: string | null | undefined): string {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function CalendarFeeds() {
  const [feeds, setFeeds] = useState<Feed[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  // null = closed, "new" = add, else the feed being edited.
  const [editing, setEditing] = useState<Feed | "new" | null>(null);
  const [connecting, setConnecting] = useState<Feed | null>(null);

  const load = useCallback(async () => {
    const client = getClient();
    try {
      const [rows, persons] = await Promise.all([listAllPages<Feed>(client.models.homeCalendarFeed), listAllPages<Person>(client.models.homePerson)]);
      setFeeds(rows.sort((a, b) => a.name.localeCompare(b.name)));
      setPeople(householdMembers(persons).sort((a, b) => a.name.localeCompare(b.name)));
    } catch (err: any) {
      Alert.alert("Couldn't load feeds", err?.message ?? String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  async function update(input: Parameters<ReturnType<typeof getClient>["models"]["homeCalendarFeed"]["update"]>[0]) {
    const { errors } = await getClient().models.homeCalendarFeed.update(input);
    if (errors?.length) Alert.alert("Couldn't save", errors[0].message);
  }

  async function toggleActive(feed: Feed) {
    setFeeds((prev) => prev.map((f) => (f.id === feed.id ? { ...f, active: feed.active === false } : f)));
    await update({ id: feed.id, active: feed.active === false });
    await load();
  }

  /** One two-way feed at most takes the events made in the app. */
  async function toggleWriteNew(feed: Feed) {
    const next = feed.writeNewEvents !== true;
    if (next) for (const f of otherWriteNewFeeds(feeds, feed.id)) await update({ id: f.id, writeNewEvents: false });
    await update({ id: feed.id, writeNewEvents: next });
    await load();
  }

  function disconnect(feed: Feed) {
    Alert.alert(`Make ${feed.name} read-only again?`, "The app stops writing its edits to iCloud; events already there stay.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Disconnect",
        style: "destructive",
        onPress: async () => {
          await update({ id: feed.id, caldavUrl: null, writeNewEvents: false });
          await load();
        },
      },
    ]);
  }

  function remove(feed: Feed) {
    // Its imported events stay on the calendar (they just stop syncing), like the web.
    Alert.alert(`Delete feed "${feed.name}"?`, "Imported events will stay on the calendar but will stop syncing.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          await getClient().models.homeCalendarFeed.delete({ id: feed.id });
          setFeeds((prev) => prev.filter((f) => f.id !== feed.id));
        },
      },
    ]);
  }

  async function syncNow() {
    setSyncing(true);
    try {
      const { data, errors } = await getClient().mutations.syncCalendarFeeds({});
      if (errors?.length) throw new Error(errors[0].message);
      const r = describeFeedSync(data);
      Alert.alert(r.title, r.detail);
      await load();
    } catch (err: any) {
      Alert.alert("Sync failed", err?.message ?? String(err));
    } finally {
      setSyncing(false);
    }
  }

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <ScreenHeader
        title="Calendar feeds"
        right={
          <View style={{ flexDirection: "row" }}>
            {feeds.length > 0 && <HeaderButton icon="sync-outline" onPress={syncNow} busy={syncing} />}
            <HeaderButton icon="add" onPress={() => setEditing("new")} />
          </View>
        }
      />
      {loading ? (
        <View style={fs.center}>
          <ActivityIndicator />
        </View>
      ) : (
        <ScrollView contentContainerStyle={fs.body} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
          <Text style={fs.muted}>
            External calendars, synced every 15 minutes. ICS / webcal subscriptions are read-only; "Make two-way" links one to an iCloud calendar so it also gets
            the app's edits.
          </Text>
          {feeds.length === 0 && (
            <View style={fs.card}>
              <Text style={fs.text}>No feeds yet.</Text>
              <Text style={fs.muted}>Add an iCloud shared calendar, a Google Calendar ICS export, or any webcal subscription URL to pull its events in.</Text>
            </View>
          )}
          {feeds.map((feed) => (
            <FeedCard
              key={feed.id}
              feed={feed}
              people={people}
              onToggle={() => void toggleActive(feed)}
              onEdit={() => setEditing(feed)}
              onDelete={() => remove(feed)}
              onWriteNew={() => void toggleWriteNew(feed)}
              onConnect={() => setConnecting(feed)}
              onDisconnect={() => disconnect(feed)}
            />
          ))}
        </ScrollView>
      )}

      <FeedFormModal
        feed={editing === "new" ? null : editing}
        visible={editing !== null}
        people={people}
        onClose={() => setEditing(null)}
        onSaved={load}
      />
      <ICloudConnectModal feed={connecting} feeds={feeds} onClose={() => setConnecting(null)} onDone={() => void load()} />
    </SafeAreaView>
  );
}

function FeedCard({
  feed,
  people,
  onToggle,
  onEdit,
  onDelete,
  onWriteNew,
  onConnect,
  onDisconnect,
}: {
  feed: Feed;
  people: Person[];
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onWriteNew: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const hasError = !!feed.lastSyncError;
  const twoWay = isTwoWayFeed(feed);
  const paused = feed.active === false;
  return (
    <View style={[fs.card, paused && { opacity: 0.6 }]}>
      <View style={fs.rowBetween}>
        <Pressable onPress={onEdit} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={[styles.dot, { backgroundColor: feed.color ?? DEFAULT_COLOR }]} />
          <Text style={[fs.cardTitle, { flexShrink: 1 }]} numberOfLines={1}>
            {feed.name}
          </Text>
        </Pressable>
        <Switch value={!paused} onValueChange={onToggle} />
      </View>
      <View style={styles.pills}>
        {paused && <Pill label="Paused" />}
        {hasError && <Pill label="Error" color={DANGER} />}
        {twoWay && <Pill label="Two-way" color={GOOD} />}
        {typeof feed.eventCount === "number" && !hasError && <Pill label={`${feed.eventCount} event${feed.eventCount === 1 ? "" : "s"}`} />}
      </View>
      <Text style={fs.muted}>Last sync: {lastSync(feed.lastSyncedAt)}</Text>
      <Text style={fs.muted}>
        Whose: {feedOwnerLabel(feed, people)} · Used in: {feedUsesOf(feed).map((u) => FEED_USE_LABELS[u]).join(", ")}
      </Text>
      {twoWay && (
        <Text style={fs.muted}>
          {feed.writeNewEvents ? "Events made in the app are added here. " : "Events made in the app stay in the app. "}
          <Text style={fs.link} onPress={onWriteNew}>
            {feed.writeNewEvents ? "Stop" : "Add them here"}
          </Text>
        </Text>
      )}
      {twoWay && (feed.newEventPersonIds ?? []).some(Boolean) && (
        <Text style={fs.muted}>
          New events for {(feed.newEventPersonIds ?? []).map((id) => people.find((p) => p.id === id)?.name).filter(Boolean).join(", ") || "someone"} go here.
        </Text>
      )}
      {hasError && <Text style={[fs.muted, { color: DANGER }]}>{feed.lastSyncError}</Text>}
      <Text style={styles.url} numberOfLines={1}>
        {feed.url}
      </Text>
      <View style={styles.actions}>
        {(canLinkToICloud(feed) || twoWay) && <Action label={twoWay ? "Change iCloud link" : "Make two-way (iCloud)"} onPress={onConnect} />}
        {twoWay && <Action label="Disconnect" onPress={onDisconnect} muted />}
        <View style={{ flex: 1 }} />
        <Pressable onPress={onEdit} hitSlop={8} accessibilityLabel="Edit feed">
          <Ionicons name="create-outline" size={20} color={ACCENT} />
        </Pressable>
        <Pressable onPress={onDelete} hitSlop={8} accessibilityLabel="Delete feed">
          <Ionicons name="trash-outline" size={20} color={DANGER} />
        </Pressable>
      </View>
    </View>
  );
}

function Pill({ label, color }: { label: string; color?: string }) {
  return (
    <View style={[fs.pill, color ? { backgroundColor: `${color}1a` } : null]}>
      <Text style={[fs.pillText, color ? { color } : null]}>{label}</Text>
    </View>
  );
}

function Action({ label, onPress, muted }: { label: string; onPress: () => void; muted?: boolean }) {
  return (
    <Pressable onPress={onPress} hitSlop={6}>
      <Text style={[fs.link, muted && { color: "#888" }]}>{label}</Text>
    </Pressable>
  );
}

function FeedFormModal({ feed, visible, people, onClose, onSaved }: { feed: Feed | null; visible: boolean; people: Person[]; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [owner, setOwner] = useState("ASK");
  const [uses, setUses] = useState<FeedUse[]>([...FEED_USES]);
  // Two-way feeds: whose new app events go here when no calendar is picked.
  const [newFor, setNewFor] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setName(feed?.name ?? "");
    setUrl(feed?.url ?? "");
    setColor(feed?.color ?? DEFAULT_COLOR);
    setOwner(feed ? feedOwnerValue(feed) : "ASK");
    setUses(feedUsesOf(feed));
    setNewFor((feed?.newEventPersonIds ?? []).filter((x): x is string => !!x));
  }, [visible, feed]);

  async function save() {
    if (!name.trim() || !url.trim()) return Alert.alert("Name and URL are required");
    if (!uses.length) return Alert.alert("Pick at least one place to use it (or pause the feed)");
    setBusy(true);
    try {
      const client = getClient();
      const fields = { name: name.trim(), url: url.trim(), color, ...feedOwnerFields(owner), uses, ...(feed && isTwoWayFeed(feed) ? { newEventPersonIds: newFor } : {}) };
      const { errors } = feed ? await client.models.homeCalendarFeed.update({ id: feed.id, ...fields }) : await client.models.homeCalendarFeed.create({ ...fields, active: true });
      if (errors?.length) throw new Error(errors[0].message);
      await onSaved();
      onClose();
      Alert.alert(
        feed ? "Feed updated" : "Feed added",
        feed ? "Owner and where it's used apply right away; URL changes on the next sync." : "The first sync runs within 15 minutes.",
      );
    } catch (err: any) {
      Alert.alert("Save failed", err?.message ?? String(err));
    } finally {
      setBusy(false);
    }
  }

  const owners = [{ id: "ASK", name: "Assign each event" }, ...people.map((p) => ({ id: p.id, name: p.name })), { id: "HOUSEHOLD", name: "Household" }];
  const hexOk = /^#[0-9a-fA-F]{6}$/.test(color);
  const st = formStyles;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={st.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={st.header}>
          <Pressable onPress={onClose} disabled={busy}>
            <Text style={st.cancel}>Cancel</Text>
          </Pressable>
          <Text style={st.headerTitle}>{feed ? "Edit feed" : "New feed"}</Text>
          <Pressable onPress={save} disabled={busy}>
            {busy ? <ActivityIndicator /> : <Text style={st.save}>{feed ? "Save" : "Add"}</Text>}
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={st.body} keyboardShouldPersistTaps="handled">
          <Text style={st.label}>Name</Text>
          <TextInput style={st.input} value={name} onChangeText={setName} placeholder="e.g. Cris shared calendar" placeholderTextColor="#aaa" editable={!busy} />
          <Text style={st.label}>URL</Text>
          <TextInput
            style={st.input}
            value={url}
            onChangeText={setUrl}
            placeholder="webcal://p68-caldav.icloud.com/published/…"
            placeholderTextColor="#aaa"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!busy}
          />
          <Text style={st.hint}>ICS / webcal / https URL that returns an .ics file.</Text>

          <Text style={st.label}>Color</Text>
          <View style={st.chipRow}>
            {SWATCHES.map((c) => (
              <Pressable
                key={c}
                onPress={() => setColor(c)}
                disabled={busy}
                style={[styles.swatch, { backgroundColor: c, borderWidth: color.toLowerCase() === c.toLowerCase() ? 3 : 0 }]}
              />
            ))}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View style={[styles.swatch, { backgroundColor: hexOk ? color : "#eee" }]} />
            <TextInput style={[st.input, { flex: 1 }]} value={color} onChangeText={setColor} autoCapitalize="none" autoCorrect={false} editable={!busy} />
          </View>
          <Text style={st.hint}>Tints this feed's events on the calendar.</Text>

          <Text style={st.label}>Whose events are these?</Text>
          <View style={st.chipRow}>
            {owners.map((o) => {
              const on = owner === o.id;
              return (
                <Pressable key={o.id} onPress={() => setOwner(o.id)} disabled={busy} style={[st.chip, on && st.chipOn]}>
                  <Text style={[st.chipText, on && st.chipTextOn]}>{o.name}</Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={st.hint}>Where they go in the week planner. Assigning a single event still overrides this.</Text>

          {feed && isTwoWayFeed(feed) && (
            <>
              <Text style={st.label}>New events for</Text>
              <View style={st.chipRow}>
                {people.map((p) => {
                  const on = newFor.includes(p.id);
                  return (
                    <Pressable key={p.id} onPress={() => setNewFor(on ? newFor.filter((x) => x !== p.id) : [...newFor, p.id])} disabled={busy} style={[st.chip, on && st.chipOn]}>
                      <Text style={[st.chipText, on && st.chipTextOn]}>{p.name}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={st.hint}>An event made in the app for these people goes to this calendar unless you pick another. Anyone else's goes to the calendar marked "Add them here".</Text>
            </>
          )}

          <Text style={st.label}>Use it in</Text>
          {FEED_USES.map((u) => (
            <View key={u} style={st.switchRow}>
              <Text style={st.switchLabel}>{FEED_USE_LABELS[u]}</Text>
              <Switch
                value={uses.includes(u)}
                disabled={busy}
                onValueChange={(on) => setUses(FEED_USES.filter((x) => (x === u ? on : uses.includes(x))))}
              />
            </View>
          ))}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  dot: { width: 12, height: 12, borderRadius: 3 },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  url: { fontSize: 11, color: "#aaa", fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" },
  actions: { flexDirection: "row", alignItems: "center", gap: 14, marginTop: 2 },
  swatch: { width: 30, height: 30, borderRadius: 15, borderColor: "#222" },
});
