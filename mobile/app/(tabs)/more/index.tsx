// "More" tab. A launcher, in the web sidebar's sections (To-do, Events, People,
// Home, Finance by the web's finance groups, Files, Media), for features that don't earn their own bottom-tab
// slot, the web sidebar's settings pages (Settings, Calendar feeds,
// Security, Usage), and sign-out.

import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect, useNavigation } from "expo-router";
import { goFinanceHome } from "../../../lib/tab-home";
import { Fragment, useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { getClient } from "../../../lib/amplify";
import { signOut } from "../../../lib/auth";
import { SPECIES_EMOJI, type PetSpecies } from "../../../lib/pets";
import { usePerson } from "../../../lib/use-person";
import { FINANCE_SCREEN_GROUPS } from "../../../lib/finance-groups";

interface FeatureRow {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  route: string;
  /** Screens inside the feature: the row expands to list them, so one tap lands on Budget instead of Overview → Budget. */
  sub?: { label: string; route: string }[];
}

// Grouped like the web sidebar (config/nav.ts NAV_SECTIONS), so the list reads in sections.
const FEATURE_SECTIONS: { label: string; rows: FeatureRow[] }[] = [
  {
    label: "To-do",
    rows: [
      { label: "Tasks", icon: "checkmark-circle-outline", route: "/more/tasks" },
      { label: "Shopping", icon: "cart-outline", route: "/more/shopping" },
      { label: "Checklists", icon: "checkbox-outline", route: "/more/checklists" },
      { label: "Reminders", icon: "alarm-outline", route: "/more/reminders" },
    ],
  },
  {
    label: "Events",
    rows: [
      { label: "Trips", icon: "airplane-outline", route: "/more/trips" },
    ],
  },
  {
    label: "People",
    rows: [
      { label: "Health", icon: "medkit-outline", route: "/more/health" },
      { label: "Household", icon: "home-outline", route: "/more/household" },
      {
        label: "Contacts",
        icon: "people-outline",
        route: "/more/contacts",
        sub: [
          { label: "People", route: "/more/contacts?tab=people" },
          { label: "Businesses", route: "/more/contacts?tab=businesses" },
        ],
      },
      { label: "Pets", icon: "paw-outline", route: "/more/pets" },
      { label: "Places", icon: "location-outline", route: "/more/places" },
    ],
  },
  {
    label: "Home",
    rows: [
      { label: "Map", icon: "map-outline", route: "/more/map" },
      { label: "Home devices", icon: "home-outline", route: "/more/home" },
      { label: "Cameras", icon: "videocam-outline", route: "/more/cameras" },
      { label: "Inventory", icon: "cube-outline", route: "/more/inventory" },
      { label: "Invoices", icon: "receipt-outline", route: "/more/invoices" },
      {
        label: "Wardrobe",
        icon: "shirt-outline",
        route: "/more/wardrobe",
        sub: [
          { label: "Closet", route: "/more/wardrobe?tab=closet" },
          { label: "Looks", route: "/more/wardrobe?tab=looks" },
          { label: "Suggest", route: "/more/wardrobe?tab=suggest" },
          { label: "Trips", route: "/more/wardrobe?tab=trips" },
        ],
      },
    ],
  },
  {
    // The web's finance groups (mobile/lib/finance-groups.ts): Overview, then
    // one row per group with a chevron that opens its screens.
    label: "Finance",
    rows: [
      { label: "Overview", icon: "wallet-outline", route: "/finance" },
      ...FINANCE_SCREEN_GROUPS.map((g) => ({
        label: g.name,
        icon: g.icon,
        route: `/finance#${g.key}`,
        sub: g.items.map((it) => ({ label: it.label, route: `/finance/${it.route}` })),
      })),
    ],
  },
  {
    label: "Files",
    rows: [
      { label: "Documents", icon: "document-text-outline", route: "/more/documents" },
      { label: "Artifacts", icon: "document-outline", route: "/more/notes" },
      { label: "Attachments", icon: "attach-outline", route: "/more/attachments" },
    ],
  },
  {
    label: "Media",
    rows: [
      {
        label: "Photos",
        icon: "images-outline",
        route: "/more/photos",
        sub: [
          { label: "Photos", route: "/more/photos" },
          { label: "Albums", route: "/more/photos?tab=albums" },
        ],
      },
    ],
  },
];

// The web sidebar's account links (config/nav.ts ACCOUNT_LINKS), shown to everyone like there.
const SETTINGS_ROWS: FeatureRow[] = [
  { label: "Settings", icon: "settings-outline", route: "/more/settings" },
  { label: "Calendar feeds", icon: "calendar-outline", route: "/more/calendar-feeds" },
  { label: "Security", icon: "lock-closed-outline", route: "/more/security" },
  { label: "Usage", icon: "stats-chart-outline", route: "/more/usage" },
];

export default function More() {
  const navigation = useNavigation();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (route: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(route)) next.delete(route);
      else next.add(route);
      return next;
    });
  // Pets expand into one row per active pet, so a pet is one tap away.
  const [pets, setPets] = useState<{ id: string; name: string; species?: string | null }[]>([]);
  useFocusEffect(
    useCallback(() => {
      void getClient()
        .models.homePet.list()
        .then(({ data }) =>
          setPets(
            (data ?? [])
              .filter((p) => p.active !== false)
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((p) => ({ id: p.id, name: p.name, species: p.species })),
          ),
        )
        .catch(() => {});
    }, []),
  );
  const sections = useMemo(
    () =>
      FEATURE_SECTIONS.map((sec) => ({
        ...sec,
        rows: sec.rows.map((r) =>
        r.route === "/more/pets" && pets.length
          ? {
              ...r,
              sub: [
                { label: "All pets", route: "/more/pets" },
                ...pets.map((p) => ({
                  label: `${SPECIES_EMOJI[(p.species ?? "OTHER") as PetSpecies] ?? ""} ${p.name}`.trim(),
                  route: `/more/pets/${p.id}`,
                })),
              ],
            }
          : r,
        ),
      })),
    [pets],
  );
  const personState = usePerson();
  const personLabel =
    personState.status === "found"
      ? personState.person.name
      : personState.status === "loading"
        ? "…"
        : "(not linked)";

  return (
    <SafeAreaView style={styles.screen} edges={["top"]}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.heading}>More</Text>

        {sections.map(({ label, rows }) => (
          <Fragment key={label}>
            <Text style={styles.sectionTitle}>{label}</Text>
            <View style={styles.card}>
              {rows.map((r, i) => {
                const expanded = !!r.sub && open.has(r.route);
                const last = i === rows.length - 1;
                return (
                  <Fragment key={r.route}>
                    <Pressable
                      onPress={() => (r.sub ? toggle(r.route) : r.route === "/finance" ? goFinanceHome(navigation.getParent() as any) : router.push(r.route as any))}
                      style={({ pressed }) => [
                        styles.row,
                        (!last || expanded) && styles.rowDivider,
                        pressed && styles.rowPressed,
                      ]}
                      accessibilityState={r.sub ? { expanded } : undefined}
                    >
                      <View style={styles.rowLeft}>
                        <Ionicons name={r.icon} size={20} color="#735f55" />
                        <Text style={styles.rowLabel}>{r.label}</Text>
                      </View>
                      <Ionicons
                        name={r.sub ? (expanded ? "chevron-up" : "chevron-down") : "chevron-forward"}
                        size={18}
                        color="#bbb"
                      />
                    </Pressable>
                    {expanded &&
                      r.sub!.map((s, j) => (
                        <Pressable
                          key={s.route}
                          // Finance's Overview goes back to the Finance home, even with
                          // another finance screen open (lib/tab-home.ts).
                          onPress={() => (s.route === "/finance" ? goFinanceHome(navigation.getParent() as any) : router.push(s.route as any))}
                          style={({ pressed }) => [
                            styles.row,
                            styles.subRow,
                            (!last || j < r.sub!.length - 1) && styles.rowDivider,
                            pressed && styles.rowPressed,
                          ]}
                        >
                          <Text style={styles.subLabel}>{s.label}</Text>
                          <Ionicons name="chevron-forward" size={16} color="#ccc" />
                    </Pressable>
                  ))}
              </Fragment>
            );
          })}
        </View>
          </Fragment>
        ))}

        <Text style={styles.sectionTitle}>Settings</Text>
        <View style={styles.card}>
          {SETTINGS_ROWS.map((r, i) => (
            <Pressable
              key={r.route}
              onPress={() => router.push(r.route as any)}
              style={({ pressed }) => [styles.row, i < SETTINGS_ROWS.length - 1 && styles.rowDivider, pressed && styles.rowPressed]}
            >
              <View style={styles.rowLeft}>
                <Ionicons name={r.icon} size={20} color="#735f55" />
                <Text style={styles.rowLabel}>{r.label}</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color="#bbb" />
            </Pressable>
          ))}
        </View>

        <Text style={styles.sectionTitle}>Account</Text>
        <View style={styles.card}>
          <View style={[styles.row, styles.rowDivider]}>
            <Text style={styles.rowLabel}>Signed in as</Text>
            <Text style={styles.rowValue}>{personLabel}</Text>
          </View>
          <Pressable
            onPress={signOut}
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
          >
            <Text style={[styles.rowLabel, styles.danger]}>Sign out</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  scroll: { padding: 20, paddingBottom: 40 },
  heading: { fontSize: 28, fontWeight: "600", marginBottom: 16 },
  sectionTitle: {
    fontSize: 13,
    fontWeight: "600",
    color: "#888",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginTop: 8,
    marginBottom: 8,
  },
  card: {
    backgroundColor: "#fff",
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#e5e5e5",
    marginBottom: 8,
  },
  row: {
    flexDirection: "row",
    paddingHorizontal: 14,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "space-between",
  },
  rowLeft: { flexDirection: "row", alignItems: "center", gap: 10 },
  rowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#eee",
  },
  rowPressed: { backgroundColor: "#f4f4f4" },
  rowLabel: { fontSize: 15 },
  subRow: { paddingLeft: 44, paddingVertical: 10, backgroundColor: "#fafafa" },
  subLabel: { fontSize: 14, color: "#444" },
  rowValue: { color: "#666", fontSize: 14 },
  danger: { color: "#c44" },
});
