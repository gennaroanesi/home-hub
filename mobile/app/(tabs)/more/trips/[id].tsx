// Trip detail, like the web trip page: the header (name, type, dates,
// destination; the pencil edits the trip), Legs (transport, sorted by
// sortOrder then departAt) and Reservations (hotels / tickets / etc, sorted
// by sortOrder then startAt), each with + and tap-to-edit and a link to its
// confirmation `url`; then the trip's checklists, ticked in place
// (TripChecklists), its reminders and notes, files (AttachmentSection) and
// photos from albums linked to it (TripPhotos).
//
// Times are wall-clock — see lib/trip.ts for the parse / format
// helpers and why we don't route through `new Date()`.

import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { useBack } from "../../../../lib/tab-home";
import { SafeAreaView } from "react-native-safe-area-context";

import { getClient } from "../../../../lib/amplify";
import { usePeople } from "../../../../lib/use-people";
import { TripFormModal } from "../../../../components/TripFormModal";
import { TripLegFormModal } from "../../../../components/TripLegFormModal";
import { TripReservationFormModal } from "../../../../components/TripReservationFormModal";
import { type Trip, type TripLeg, type TripReservation } from "../../../../lib/trip";
import { LegRow, ReservationRow, TripHeader } from "../../../../components/TripRows";
import { OfflineTripCard } from "../../../../components/OfflineTripCard";
import { TripLinksSection } from "../../../../components/TripLinksSection";
import { OfflineTripView } from "../../../../components/OfflineTripView";
import { loadOfflinePack } from "../../../../lib/trip-offline";
import { onlineNow } from "../../../../lib/use-online";
import type { OfflineTripPack } from "../../../../../lib/trip-offline";
import { TripChecklists } from "../../../../components/checklists/TripChecklists";
import { TripPhotos } from "../../../../components/TripPhotos";
import { AttachmentSection } from "../../../../components/AttachmentSection";
import { RemindersSection } from "../../../../components/RemindersSection";
import { LinkedNotesSection } from "../../../../components/LinkedNotesSection";
import { buildReminderDefaultsForTrip } from "../../../../../lib/reminder-defaults";
import { listAllPages } from "../../../../../lib/list-all";

interface TripData {
  trip: Trip;
  legs: TripLeg[];
  reservations: TripReservation[];
}

export default function TripDetail() {
  // Back: the screen under this one, or /more/trips when opened from outside (lib/tab-home.ts).
  const leave = useBack("/more/trips");
  const { id } = useLocalSearchParams<{ id: string }>();
  const { people } = usePeople();
  const [data, setData] = useState<TripData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tripModalOpen, setTripModalOpen] = useState(false);
  const [editingLeg, setEditingLeg] = useState<TripLeg | null>(null);
  const [legModalOpen, setLegModalOpen] = useState(false);
  const [editingReservation, setEditingReservation] =
    useState<TripReservation | null>(null);
  const [reservationModalOpen, setReservationModalOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  // The copy saved on the phone, shown when offline or the trip can't load.
  const [offline, setOffline] = useState<{ pack: OfflineTripPack; reason: "offline" | "failed" } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2200);
    return () => clearTimeout(t);
  }, [toast]);

  const load = useCallback(async () => {
    if (!id) return;
    const showSaved = async (reason: "offline" | "failed") => {
      const pack = await loadOfflinePack(id);
      if (!pack) return false;
      setOffline({ pack, reason });
      setLoading(false);
      return true;
    };
    if (!(await onlineNow()) && (await showSaved("offline"))) return;
    const client = getClient();
    let tripRes, legsRes, resRes;
    try {
      [tripRes, legsRes, resRes] = await Promise.all([
        client.models.homeTrip.get({ id }),
        listAllPages<TripLeg>(client.models.homeTripLeg, { filter: { tripId: { eq: id } } }).then((data) => ({ data })),
        listAllPages<TripReservation>(client.models.homeTripReservation, { filter: { tripId: { eq: id } } }).then((data) => ({ data })),
      ]);
    } catch (e) {
      if (await showSaved("failed")) return;
      throw e;
    }
    if (!tripRes.data && tripRes.errors?.length && (await showSaved("failed"))) return;
    setOffline(null);
    if (!tripRes.data) {
      setData(null);
      setLoading(false);
      return;
    }
    const legs = (legsRes.data ?? []).sort((a, b) => {
      const so = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
      if (so !== 0) return so;
      return (a.departAt ?? "").localeCompare(b.departAt ?? "");
    });
    const reservations = (resRes.data ?? []).sort((a, b) => {
      const so = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
      if (so !== 0) return so;
      return (a.startAt ?? "").localeCompare(b.startAt ?? "");
    });
    setData({ trip: tripRes.data, legs, reservations });
    setLoading(false);
  }, [id]);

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

  return (
    <SafeAreaView style={styles.screen} edges={["top"]}>
      <View style={styles.header}>
        <Pressable onPress={() => leave()} hitSlop={12} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={28} color="#735f55" />
        </Pressable>
        <Text style={styles.heading} numberOfLines={1}>
          {data?.trip.name ?? offline?.pack.trip.name ?? "Trip"}
        </Text>
        {data && (
          <Pressable
            onPress={() => setTripModalOpen(true)}
            hitSlop={12}
            style={styles.editBtn}
          >
            <Ionicons name="create-outline" size={22} color="#735f55" />
          </Pressable>
        )}
      </View>
      {toast && (
        <View style={styles.toast} pointerEvents="none">
          <Ionicons name="checkmark-circle" size={16} color="#fff" />
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      )}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator />
        </View>
      ) : offline ? (
        <ScrollView
          contentContainerStyle={styles.body}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        >
          <OfflineTripView pack={offline.pack} reason={offline.reason} />
        </ScrollView>
      ) : !data ? (
        <Text style={styles.empty}>Trip not found.</Text>
      ) : (
        <ScrollView
          contentContainerStyle={styles.body}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
          }
        >
          <TripHeader trip={data.trip} />
          <OfflineTripCard trip={data.trip} />

          <Pressable
            onPress={() => router.push(`/more/wardrobe/trip/${data.trip.id}` as any)}
            style={({ pressed }) => [styles.looksLink, pressed && { opacity: 0.7 }]}
          >
            <Ionicons name="shirt-outline" size={18} color="#735f55" />
            <Text style={styles.looksLinkText}>Trip looks & packing</Text>
            <Ionicons name="chevron-forward" size={16} color="#bbb" />
          </Pressable>

          <View style={styles.sectionHeader}>
            <Text style={styles.sectionLabel}>Legs</Text>
            <Pressable
              onPress={() => {
                setEditingLeg(null);
                setLegModalOpen(true);
              }}
              hitSlop={12}
            >
              <Ionicons name="add-circle-outline" size={22} color="#735f55" />
            </Pressable>
          </View>
          {data.legs.length === 0 ? (
            <Text style={styles.empty}>No legs.</Text>
          ) : (
            <View style={styles.card}>
              {data.legs.map((l, i) => (
                <LegRow
                  key={l.id}
                  leg={l}
                  divider={i < data.legs.length - 1}
                  onEdit={() => {
                    setEditingLeg(l);
                    setLegModalOpen(true);
                  }}
                />
              ))}
            </View>
          )}

          <View style={styles.sectionHeader}>
            <Text style={styles.sectionLabel}>Reservations</Text>
            <Pressable
              onPress={() => {
                setEditingReservation(null);
                setReservationModalOpen(true);
              }}
              hitSlop={12}
            >
              <Ionicons name="add-circle-outline" size={22} color="#735f55" />
            </Pressable>
          </View>
          {data.reservations.length === 0 ? (
            <Text style={styles.empty}>No reservations.</Text>
          ) : (
            <View style={styles.card}>
              {data.reservations.map((r, i) => (
                <ReservationRow
                  key={r.id}
                  reservation={r}
                  divider={i < data.reservations.length - 1}
                  onEdit={() => {
                    setEditingReservation(r);
                    setReservationModalOpen(true);
                  }}
                />
              ))}
            </View>
          )}

          <TripChecklists entityType="TRIP" entityId={data.trip.id} entityName={data.trip.name} />

          <RemindersSection
            parentType="TRIP"
            parentId={data.trip.id}
            defaults={buildReminderDefaultsForTrip({
              name: data.trip.name,
              startDate: data.trip.startDate,
              participantIds: (data.trip.participantIds ?? []).filter((x): x is string => !!x),
            })}
          />
          <LinkedNotesSection parentType="TRIP" parentId={data.trip.id} title="Artifacts" />
          <TripLinksSection tripId={data.trip.id} onChanged={() => void load()} />

          <View style={styles.sectionHeader}>
            <Text style={styles.sectionLabel}>Files</Text>
          </View>
          <View style={[styles.card, { padding: 12 }]}>
            <AttachmentSection parentType="TRIP" parentId={data.trip.id} />
          </View>

          <TripPhotos tripId={data.trip.id} />
        </ScrollView>
      )}

      {data && (
        <TripFormModal
          visible={tripModalOpen}
          trip={data.trip}
          people={people}
          onClose={() => setTripModalOpen(false)}
          onSaved={(info) => {
            // If the trip was deleted, the next load will return null —
            // bounce back to the list. Otherwise refresh in place.
            if (info?.toast === "Trip deleted") {
              if (info?.toast) setToast(info.toast);
              leave();
              return;
            }
            void load();
            if (info?.toast) setToast(info.toast);
          }}
        />
      )}
      {data && (
        <TripLegFormModal
          visible={legModalOpen}
          tripId={data.trip.id}
          leg={editingLeg}
          onClose={() => setLegModalOpen(false)}
          onSaved={(info) => {
            void load();
            if (info?.toast) setToast(info.toast);
          }}
        />
      )}
      {data && (
        <TripReservationFormModal
          visible={reservationModalOpen}
          tripId={data.trip.id}
          reservation={editingReservation}
          onClose={() => setReservationModalOpen(false)}
          onSaved={(info) => {
            void load();
            if (info?.toast) setToast(info.toast);
          }}
        />
      )}
    </SafeAreaView>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f7f7f7" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 12,
    gap: 4,
  },
  backBtn: { padding: 4 },
  heading: { fontSize: 22, fontWeight: "600", flex: 1 },
  editBtn: { padding: 4 },
  toast: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#4e5e53",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    marginHorizontal: 20,
    marginBottom: 4,
    alignSelf: "flex-start",
    shadowColor: "#000",
    shadowOpacity: 0.12,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  toastText: { color: "#fff", fontSize: 13, fontWeight: "500" },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 8,
    marginBottom: 6,
  },
  body: { padding: 20, paddingBottom: 40 },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  empty: { color: "#888", padding: 16, textAlign: "center" },
  tripNotes: { color: "#666", marginTop: 8, fontSize: 13, lineHeight: 19 },
  looksLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#fff",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#e5e5e5",
  },
  looksLinkText: { flex: 1, fontSize: 15, color: "#222", fontWeight: "500" },
  sectionLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: "#888",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  card: {
    backgroundColor: "#fff",
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#e5e5e5",
    marginBottom: 8,
  },
});
