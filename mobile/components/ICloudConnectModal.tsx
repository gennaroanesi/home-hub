// "Make two-way (iCloud)" on the phone's Calendar feeds screen, the twin of
// components/icloud-connect-modal.tsx: link a feed to an iCloud calendar so
// the app's edits are written back (lib/calendar-sync.ts).
// 1. Apple ID + app-specific password (or the saved one) → its calendars,
//    checked by /api/calendar/icloud.
// 2. Pick the calendar, and whether events made in the app go there →
//    the login is saved (Secrets Manager), the feed gets caldavUrl, and the
//    first sync runs.

import { useEffect, useState } from "react";
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { getClient } from "../lib/amplify";
import { postWebJson } from "../lib/web-api";
import { ACCENT, formStyles as styles } from "./person-form-styles";
import { canListICloud, defaultICloudCalendar, describeFeedSync, otherWriteNewFeeds, type ICloudCalendar } from "../../lib/calendar-feeds";
import type { Schema } from "../../amplify/data/resource";

type Feed = Schema["homeCalendarFeed"]["type"];

const call = (body: Record<string, unknown>) => postWebJson("/api/calendar/icloud", body);

export function ICloudConnectModal({ feed, feeds, onClose, onDone }: { feed: Feed | null; feeds: Feed[]; onClose: () => void; onDone: () => void }) {
  const [savedId, setSavedId] = useState<string | null>(null);
  const [useSaved, setUseSaved] = useState(false);
  const [appleId, setAppleId] = useState("");
  const [password, setPassword] = useState("");
  const [calendars, setCalendars] = useState<ICloudCalendar[] | null>(null);
  const [pick, setPick] = useState("");
  const [writeNew, setWriteNew] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!feed) return;
    setCalendars(null);
    setPassword("");
    setError(null);
    setPick(feed.caldavUrl ?? "");
    setWriteNew(feed.writeNewEvents !== false);
    call({ action: "status" })
      .then((s) => {
        setSavedId(s.appleId ?? null);
        setUseSaved(!!s.appleId);
        if (s.appleId) setAppleId(s.appleId);
      })
      .catch(() => setSavedId(null));
  }, [feed]);

  const creds = () => (useSaved ? {} : { appleId: appleId.trim(), password });

  async function listCalendars() {
    setBusy(true);
    setError(null);
    try {
      const out = await call({ action: "calendars", ...creds() });
      setCalendars(out.calendars);
      setPick(defaultICloudCalendar(out.calendars as ICloudCalendar[], feed));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function connect() {
    if (!feed || !pick) return;
    setBusy(true);
    setError(null);
    try {
      const client = getClient();
      if (!useSaved) await call({ action: "save", appleId: appleId.trim(), password });
      if (writeNew) for (const f of otherWriteNewFeeds(feeds, feed.id)) await client.models.homeCalendarFeed.update({ id: f.id, writeNewEvents: false });
      const { errors } = await client.models.homeCalendarFeed.update({ id: feed.id, caldavUrl: pick, writeNewEvents: writeNew });
      if (errors?.length) throw new Error(errors[0].message);
      onDone();
      onClose();
      const { data, errors: syncErrors } = await client.mutations.syncCalendarFeeds({});
      const r = describeFeedSync(data, (syncErrors ?? []).map((e) => e.message));
      const cal = calendars?.find((c) => c.url === pick);
      Alert.alert(`${feed.name} is two-way`, `Linked to "${cal?.name ?? "iCloud"}".\n${r.ok ? r.detail : `First sync had errors: ${r.detail}`}`);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const canList = canListICloud(useSaved, appleId, password);

  return (
    <Modal visible={!!feed} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={styles.header}>
          <Pressable onPress={onClose} disabled={busy}>
            <Text style={styles.cancel}>Cancel</Text>
          </Pressable>
          <Text style={styles.headerTitle} numberOfLines={1}>
            Make two-way
          </Text>
          <Pressable onPress={connect} disabled={!pick || busy || !calendars}>
            {busy && calendars ? <ActivityIndicator /> : <Text style={[styles.save, (!pick || !calendars) && styles.disabled]}>Connect</Text>}
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <Text style={{ fontSize: 15, fontWeight: "600" }}>{feed?.name}</Text>
          <Text style={styles.hint}>Edits in the app are written back to the iCloud calendar you pick.</Text>
          <Text style={[styles.hint, { fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", fontSize: 11 }]} numberOfLines={2}>
            {feed?.url}
          </Text>

          {!!savedId && (
            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>Use the saved login ({savedId})</Text>
              <Switch value={useSaved} onValueChange={setUseSaved} disabled={busy} />
            </View>
          )}
          {!useSaved && (
            <>
              <Text style={styles.hint}>
                Use the Apple ID that has this calendar and can edit it, with an app-specific password: account.apple.com → Sign-In and Security →
                App-Specific Passwords → + (name it "Home Hub"). Not the Apple ID's own password.
              </Text>
              <Text style={styles.label}>Apple ID</Text>
              <TextInput
                style={styles.input}
                value={appleId}
                onChangeText={setAppleId}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                textContentType="username"
                editable={!busy}
              />
              <Text style={styles.label}>App-specific password</Text>
              <TextInput
                style={styles.input}
                value={password}
                onChangeText={setPassword}
                placeholder="xxxx-xxxx-xxxx-xxxx"
                placeholderTextColor="#aaa"
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!busy}
              />
            </>
          )}

          <Pressable
            onPress={listCalendars}
            disabled={!canList || busy}
            style={[styles.chip, { alignSelf: "flex-start", marginTop: 8, flexDirection: "row", gap: 6, alignItems: "center" }, (!canList || busy) && styles.disabled]}
          >
            {busy && !calendars && <ActivityIndicator size="small" />}
            <Text style={styles.chipText}>{calendars ? "Check again" : "Check and list calendars"}</Text>
          </Pressable>

          {calendars && (
            <>
              {calendars.length === 0 ? (
                <Text style={[styles.hint, { color: "#b7791f" }]}>That Apple ID has no calendars.</Text>
              ) : (
                <>
                  <Text style={styles.label}>Calendar to link</Text>
                  {calendars.map((c) => {
                    const on = pick === c.url;
                    return (
                      <Pressable
                        key={c.url}
                        onPress={() => c.writable && setPick(c.url)}
                        disabled={!c.writable || busy}
                        style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, opacity: c.writable ? 1 : 0.45 }}
                      >
                        <Ionicons name={on ? "radio-button-on" : "radio-button-off"} size={20} color={ACCENT} />
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 15 }}>{c.name}</Text>
                          {!c.writable && <Text style={styles.hint}>Read-only for this Apple ID</Text>}
                        </View>
                      </Pressable>
                    );
                  })}
                </>
              )}
              <View style={styles.switchRow}>
                <Text style={styles.switchLabel}>Events made in the app go to this calendar too</Text>
                <Switch value={writeNew} onValueChange={setWriteNew} disabled={busy} />
              </View>
            </>
          )}
          {!!error && <Text style={{ color: "#c0392b", fontSize: 14, marginTop: 8 }}>{error}</Text>}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}
