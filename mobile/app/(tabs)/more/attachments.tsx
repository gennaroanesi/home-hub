// Attachments, the native twin of /attachments: every file attached to a
// trip, event, task, visit, pet… (homeAttachment), newest first, with what
// it hangs off (tap that to go there), searchable and filtered by type
// (?q ?type, as on the web). Tap a file to open it in the in-app browser;
// files and thumbnails come through signed /api/d links (lib/file-links.ts,
// lib/file-link.ts on the server), never bare S3 URLs. Adding files stays on
// each parent's own screen (AttachmentSection). Rules: lib/attachment-list.ts.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { SafeAreaView } from "react-native-safe-area-context";

import { getClient } from "../../../lib/amplify";
import { callOp } from "../../../lib/ops";
import { fetchFileLinks } from "../../../lib/file-links";
import { ScreenHeader } from "../../../components/ScreenHeader";
import { OptionSheet } from "../../../components/wardrobe/shared";
import { ACCENT, DANGER, fs } from "../../../components/finance/ui";
import { listAllPages } from "../../../../lib/list-all";
import { appRouteForWebPath } from "../../../../lib/deep-link";
import { ATTACHMENT_PARENT_LABELS, attachmentParents, filterAttachments, formatFileSize, type AttachmentParent } from "../../../../lib/attachment-list";
import type { Schema } from "../../../../amplify/data/resource";

type Attachment = Schema["homeAttachment"]["type"];

const isUrl = (k: string) => /^https?:\/\//.test(k);
const isImage = (t: string | null | undefined) => !!t?.startsWith("image/");

function iconFor(t: string | null | undefined): keyof typeof Ionicons.glyphMap {
  if (t === "application/pdf") return "document-text-outline";
  if (t?.startsWith("image/")) return "image-outline";
  if (t?.startsWith("video/")) return "videocam-outline";
  if (t?.startsWith("audio/")) return "musical-notes-outline";
  if (t === "application/zip") return "archive-outline";
  return "document-outline";
}

export default function Attachments() {
  const params = useLocalSearchParams<{ q?: string; type?: string }>();
  const type = params.type || "all";
  const [query, setQuery] = useState(params.q ?? "");
  const [rows, setRows] = useState<Attachment[]>([]);
  const [parents, setParents] = useState<Record<string, AttachmentParent>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [typeSheet, setTypeSheet] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  // Signed links by S3 key, with when they stop working.
  const [links, setLinks] = useState<Record<string, { url: string; until: number }>>({});
  const linksRef = useRef(links);
  linksRef.current = links;

  const load = useCallback(async () => {
    const c = getClient().models;
    try {
      const [atts, trips, legs, reservations, events, tasks, visits, labs, careItems, pregnancies, people, pets, petMeds, petVaccines] = await Promise.all([
        listAllPages<Attachment>(c.homeAttachment),
        listAllPages<any>(c.homeTrip),
        listAllPages<any>(c.homeTripLeg),
        listAllPages<any>(c.homeTripReservation),
        listAllPages<any>(c.homeCalendarEvent),
        listAllPages<any>(c.homeTask),
        listAllPages<any>(c.homeMedicalVisit),
        listAllPages<any>(c.homeLabResult),
        listAllPages<any>(c.homeCareItem),
        listAllPages<any>(c.homePregnancy),
        listAllPages<any>(c.homePerson),
        listAllPages<any>(c.homePet),
        listAllPages<any>(c.homePetMedication),
        listAllPages<any>(c.homePetVaccine),
      ]);
      setRows(atts.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      setParents(attachmentParents({ trips, legs, reservations, events, tasks, visits, labs, careItems, pregnancies, people, pets, petMeds, petVaccines }));
    } catch (err: any) {
      Alert.alert("Couldn't load attachments", err?.message ?? String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The search goes into the route a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => router.setParams({ q: query.trim() || undefined } as Record<string, string>), 400);
    return () => clearTimeout(t);
  }, [query]);

  const shown = useMemo(() => filterAttachments(rows, { type, q: query }, parents), [rows, type, query, parents]);

  // Thumbnails: signed links for the first images shown (100 per request).
  useEffect(() => {
    const now = Date.now();
    const keys = shown
      .filter((a) => isImage(a.contentType) && !isUrl(a.s3Key))
      .slice(0, 100)
      .map((a) => a.s3Key)
      .filter((k) => !(linksRef.current[k]?.until > now + 60_000));
    if (!keys.length) return;
    fetchFileLinks(keys)
      .then((f) => setLinks((prev) => ({ ...prev, ...Object.fromEntries(Object.entries(f.links).map(([k, url]) => [k, { url, until: f.expiresAt }])) })))
      .catch(() => {});
  }, [shown]);

  async function open(att: Attachment) {
    if (opening) return;
    setOpening(att.id);
    try {
      let url = isUrl(att.s3Key) ? att.s3Key : undefined;
      const cached = links[att.s3Key];
      if (!url && cached && cached.until > Date.now() + 60_000) url = cached.url;
      if (!url) url = (await fetchFileLinks([att.s3Key])).links[att.s3Key];
      if (!url) throw new Error("Couldn't get a link to this file.");
      await WebBrowser.openBrowserAsync(url);
    } catch (err) {
      Alert.alert("Couldn't open the file", err instanceof Error ? err.message : String(err));
    } finally {
      setOpening(null);
    }
  }

  function remove(att: Attachment) {
    Alert.alert(`Delete "${att.caption || att.filename}"?`, undefined, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const r = await callOp("delete_attachment", { attachmentId: att.id });
          if ("error" in r) return Alert.alert("Delete failed", r.error);
          setRows((prev) => prev.filter((a) => a.id !== att.id));
        },
      },
    ]);
  }

  function goToParent(p: AttachmentParent) {
    const route = p.href ? appRouteForWebPath(p.href) : null;
    if (route) router.push(route as any);
  }

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <ScreenHeader title="Attachments" />
      <View style={styles.bar}>
        <View style={styles.search}>
          <Ionicons name="search" size={15} color="#999" />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="File name, caption or what it's on"
            placeholderTextColor="#999"
            autoCorrect={false}
            autoCapitalize="none"
            clearButtonMode="while-editing"
            style={{ flex: 1, fontSize: 14, paddingVertical: 7 }}
          />
        </View>
        <Pressable onPress={() => setTypeSheet(true)} style={[fs.chip, type !== "all" && { backgroundColor: ACCENT, borderColor: ACCENT }]}>
          <Text style={[fs.chipText, type !== "all" && fs.chipTextOn]}>{type === "all" ? "All types" : ATTACHMENT_PARENT_LABELS[type] ?? type}</Text>
        </Pressable>
      </View>
      {loading ? (
        <View style={fs.center}>
          <ActivityIndicator />
        </View>
      ) : (
        <FlatList
          data={shown}
          keyExtractor={(a) => a.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 6 }}
          ListHeaderComponent={<Text style={[fs.muted, { marginBottom: 4 }]}>{`${shown.length} of ${rows.length} files`}</Text>}
          ListEmptyComponent={<Text style={fs.empty}>{rows.length ? "No attachments match your search." : "No attachments yet. Add files from trips, tasks, events or health."}</Text>}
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
          renderItem={({ item: att }) => {
            const parent = parents[att.parentId];
            const thumb = isUrl(att.s3Key) ? att.s3Key : links[att.s3Key]?.url;
            return (
              <Pressable onPress={() => void open(att)} style={({ pressed }) => [styles.row, pressed && fs.pressed]}>
                {opening === att.id ? (
                  <View style={styles.thumb}>
                    <ActivityIndicator size="small" />
                  </View>
                ) : isImage(att.contentType) && thumb ? (
                  <Image source={{ uri: thumb }} style={styles.thumb} contentFit="cover" />
                ) : (
                  <View style={styles.thumb}>
                    <Ionicons name={iconFor(att.contentType)} size={20} color={ACCENT} />
                  </View>
                )}
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={[fs.text, { fontWeight: "500" }]} numberOfLines={1}>
                    {att.caption || att.filename}
                  </Text>
                  {parent && (
                    <Pressable onPress={() => goToParent(parent)} disabled={!parent.href} hitSlop={4}>
                      <Text style={[fs.muted, parent.href ? { color: ACCENT } : null]} numberOfLines={1}>
                        {parent.type}: {parent.name}
                      </Text>
                    </Pressable>
                  )}
                  <Text style={[fs.muted, { fontSize: 11 }]} numberOfLines={1}>
                    {[att.caption ? att.filename : null, formatFileSize(att.sizeBytes), new Date(att.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }), att.uploadedBy]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                </View>
                <Pressable onPress={() => remove(att)} hitSlop={10} accessibilityLabel="Delete attachment">
                  <Ionicons name="trash-outline" size={18} color={DANGER} />
                </Pressable>
              </Pressable>
            );
          }}
        />
      )}
      <OptionSheet
        visible={typeSheet}
        title="Attached to"
        options={[{ value: "all", label: "All types" }, ...Object.entries(ATTACHMENT_PARENT_LABELS).map(([value, label]) => ({ value, label }))]}
        selected={type}
        onPick={(v) => router.setParams({ type: v === "all" ? undefined : v } as Record<string, string>)}
        onClose={() => setTypeSheet(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingBottom: 8, alignItems: "center" },
  search: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "#fff", borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: "#ddd", paddingHorizontal: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: "#fff", borderRadius: 10, padding: 10 },
  thumb: { width: 48, height: 48, borderRadius: 6, backgroundColor: "#f3f1ef", alignItems: "center", justifyContent: "center" },
});
