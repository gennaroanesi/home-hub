// A trip's header card and its leg / reservation rows, shared by the trip
// screen and its saved offline copy (components/OfflineTripView.tsx).
// onEdit left out = read-only (offline).

import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import {
  LEG_MODE_EMOJI,
  LEG_MODE_LABEL,
  RESERVATION_EMOJI,
  TRIP_TYPE_CONFIG,
  type LegMode,
  type ReservationType,
  type Trip,
  type TripLeg,
  type TripReservation,
  type TripType,
  formatLegDateShort,
  formatLegTime,
  formatTripRange,
  shortLocation,
} from "../lib/trip";
import { NotesText } from "./NotesField";

export function TripHeader({ trip }: { trip: Trip }) {
  const type = (trip.type as TripType | null) ?? null;
  const typeConfig = type ? TRIP_TYPE_CONFIG[type] : null;
  const dest = shortLocation(trip.destination);
  return (
    <View style={styles.tripCard}>
      <Text style={styles.tripName}>{trip.name}</Text>
      <View style={styles.tripMetaRow}>
        <Text style={styles.tripMeta}>
          {formatTripRange(trip.startDate, trip.endDate)}
        </Text>
        {dest && (
          <>
            <Text style={styles.tripMetaSep}>•</Text>
            <Text style={styles.tripMeta}>{dest}</Text>
          </>
        )}
        {typeConfig && (
          <View style={[styles.typeChip, { backgroundColor: typeConfig.color }]}>
            <Text style={styles.typeChipText}>{typeConfig.label}</Text>
          </View>
        )}
      </View>
      <NotesText content={trip.notes} />
    </View>
  );
}

export function LegRow({
  leg,
  divider,
  onEdit,
}: {
  leg: TripLeg;
  divider: boolean;
  onEdit?: () => void;
}) {
  const mode = (leg.mode as LegMode | null) ?? "OTHER";
  const fromLabel = shortLocation(leg.fromLocation) ?? "—";
  const toLabel = shortLocation(leg.toLocation) ?? "—";
  const departDate = formatLegDateShort(leg.departAt);
  const departTime = formatLegTime(leg.departAt);
  const arriveTime = formatLegTime(leg.arriveAt);

  // Headline depends on mode: flights pull airline + flight number,
  // personal flights pull aircraft, others fall back to the mode label.
  let headline = LEG_MODE_LABEL[mode];
  if (mode === "COMMERCIAL_FLIGHT") {
    const parts = [leg.airline, leg.flightNumber].filter(Boolean);
    if (parts.length > 0) headline = parts.join(" ");
  } else if (mode === "PERSONAL_FLIGHT" && leg.aircraft) {
    headline = leg.aircraft;
  }

  return (
    <Pressable
      onPress={onEdit}
      disabled={!onEdit}
      style={[styles.row, divider && styles.rowDivider]}
    >
      <Text style={styles.legEmoji}>{LEG_MODE_EMOJI[mode]}</Text>
      <View style={styles.rowMain}>
        <Text style={styles.rowTitle}>{headline}</Text>
        <Text style={styles.rowMeta}>
          {fromLabel} {departTime}
          {arriveTime ? ` → ${toLabel} ${arriveTime}` : toLabel ? ` → ${toLabel}` : ""}
        </Text>
        {departDate && <Text style={styles.rowMetaQuiet}>{departDate}</Text>}
        {!!leg.confirmationCode && (
          <Text style={styles.confirmationCode} selectable>
            Confirmation: {leg.confirmationCode}
          </Text>
        )}
      </View>
      {leg.url && (
        <Pressable
          onPress={(e) => {
            e.stopPropagation();
            Linking.openURL(leg.url!);
          }}
          hitSlop={12}
          style={styles.openBtn}
        >
          <Ionicons name="open-outline" size={18} color="#735f55" />
        </Pressable>
      )}
    </Pressable>
  );
}

export function ReservationRow({
  reservation,
  divider,
  onEdit,
}: {
  reservation: TripReservation;
  divider: boolean;
  onEdit?: () => void;
}) {
  const type = (reservation.type as ReservationType | null) ?? "OTHER";
  const startDate = formatLegDateShort(reservation.startAt);
  const endDate = formatLegDateShort(reservation.endAt);
  const dateLabel =
    startDate && endDate && startDate !== endDate
      ? `${startDate} – ${endDate}`
      : startDate || endDate;
  const loc = shortLocation(reservation.location);

  return (
    <Pressable
      onPress={onEdit}
      disabled={!onEdit}
      style={[styles.row, divider && styles.rowDivider]}
    >
      <Text style={styles.legEmoji}>{RESERVATION_EMOJI[type]}</Text>
      <View style={styles.rowMain}>
        <Text style={styles.rowTitle}>{reservation.name}</Text>
        <Text style={styles.rowMeta}>
          {dateLabel}
          {loc ? `${dateLabel ? "  •  " : ""}${loc}` : ""}
        </Text>
        {!!reservation.confirmationCode && (
          <Text style={styles.confirmationCode} selectable>
            Confirmation: {reservation.confirmationCode}
          </Text>
        )}
      </View>
      {reservation.url && (
        <Pressable
          onPress={(e) => {
            e.stopPropagation();
            Linking.openURL(reservation.url!);
          }}
          hitSlop={12}
          style={styles.openBtn}
        >
          <Ionicons name="open-outline" size={18} color="#735f55" />
        </Pressable>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tripCard: {
    backgroundColor: "#fff",
    borderRadius: 12,
    padding: 14,
    marginBottom: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#e5e5e5",
  },
  tripName: { fontSize: 18, fontWeight: "600", color: "#222" },
  tripMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 4,
  },
  tripMeta: { color: "#666", fontSize: 13 },
  tripMetaSep: { color: "#ccc", fontSize: 13 },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 12,
  },
  rowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#eee",
  },
  rowMain: { flex: 1 },
  rowTitle: { fontSize: 15, color: "#222", fontWeight: "500" },
  rowMeta: { fontSize: 13, color: "#666", marginTop: 2 },
  rowMetaQuiet: { fontSize: 12, color: "#999", marginTop: 1 },
  confirmationCode: {
    fontSize: 12,
    color: "#888",
    marginTop: 4,
    fontFamily: "Menlo",
  },
  legEmoji: { fontSize: 22, paddingTop: 2 },
  openBtn: { padding: 4 },
  typeChip: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
    marginLeft: 4,
  },
  typeChipText: {
    color: "#fff",
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
});
