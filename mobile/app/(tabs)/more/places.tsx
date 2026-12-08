// Places, the native twin of /places (docs/location.md): where everyone is
// now (where_is), this phone's location sharing (mobile/lib/location-tracking.ts),
// and the household's saved places (list_places / save_place / delete_place),
// which the phones watch for arrivals and departures. Rules: lib/location.ts.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";

import { callOp } from "../../../lib/ops";
import { formStyles } from "../../../components/person-form-styles";
import { ACCENT, DANGER, HeaderButton, fs, type OpResultOf } from "../../../components/finance/ui";
import { ScreenHeader } from "../../../components/ScreenHeader";
import {
  currentPosition,
  knownPosition,
  refreshWatchedPlaces,
  setTrailDays,
  startTracking,
  stopTracking,
  trackingStatus,
  type TrackingStatus,
} from "../../../lib/location-tracking";
import { DEFAULT_RADIUS_METERS, PLACE_KINDS, PLACE_KIND_LABELS, type PlaceKind } from "../../../../lib/location";
import { searchPlaces, shortLabel, type GeocodeResult } from "../../../../lib/geocode";
import { trailMapHtml } from "../../../../lib/trail-map";
import { usePerson } from "../../../lib/use-person";
import { useLinkParam } from "../../../components/useLinkParam";
import { useLocalSearchParams } from "expo-router";
import { NativeModules, TurboModuleRegistry } from "react-native";

type Place = OpResultOf<"list_places">["places"][number];
type Where = OpResultOf<"where_is">["people"][number];

const RADII = [75, 150, 300, 500, 1000];

export default function Places() {
  const [places, setPlaces] = useState<Place[]>([]);
  const [people, setPeople] = useState<Where[]>([]);
  const [status, setStatus] = useState<TrackingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Place | "new" | null>(null);

  const load = useCallback(async () => {
    const [p, w, s] = await Promise.all([callOp("list_places", {}), callOp("where_is", {}), trackingStatus()]);
    if ("error" in p) Alert.alert("Couldn't load places", p.error);
    else setPlaces(p.result.places);
    if (!("error" in w)) setPeople(w.result.people);
    setStatus(s);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  async function toggleSharing(on: boolean) {
    setBusy(true);
    try {
      const problem = on ? await startTracking() : await stopTracking();
      if (problem) Alert.alert(on ? "Couldn't turn on location sharing" : "Couldn't turn it off", problem);
    } catch (e: any) {
      Alert.alert("Location sharing", e?.message ?? String(e));
    } finally {
      setBusy(false);
      await load();
    }
  }

  /** Places changed: point this phone's geofences at them. */
  async function placesChanged() {
    await load();
    const s = await trackingStatus();
    if (s.supported && s.enabled) await refreshWatchedPlaces().catch(() => {});
  }

  const sharingOn = status?.supported === true && status.enabled;
  const me = usePerson();
  const myId = me.status === "found" ? me.person.id : null;
  const myTrail = people.find((p) => p.personId === myId)?.trailDays ?? 0;
  // The day view of someone's trail (a link: /places?trail=<personId>&day=…).
  const [trailFor, setTrailFor] = useState<{ personId: string; name: string; day?: string } | null>(null);
  const params = useLocalSearchParams<{ day?: string }>();
  useLinkParam("trail", !loading, (id) => setTrailFor({ personId: id, name: people.find((p) => p.personId === id)?.name ?? "", day: params.day }));

  async function changeTrail(days: 0 | 7 | 30 | 90) {
    const go = async () => {
      setBusy(true);
      const problem = await setTrailDays(days);
      setBusy(false);
      if (problem) Alert.alert("Couldn't change the trail", problem);
      await load();
    };
    if (days === 0 && myTrail > 0) {
      Alert.alert("Stop keeping your trail?", "The trail kept so far is deleted.", [
        { text: "Cancel", style: "cancel" },
        { text: "Delete trail", style: "destructive", onPress: () => void go() },
      ]);
    } else await go();
  }

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <ScreenHeader title="Places" right={<HeaderButton icon="add" onPress={() => setEditing("new")} />} />
      {loading ? (
        <View style={fs.center}>
          <ActivityIndicator />
        </View>
      ) : (
        <ScrollView contentContainerStyle={fs.body} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
          <View style={fs.card}>
            <View style={fs.rowBetween}>
              <Text style={[fs.cardTitle, { flex: 1 }]}>Share my location</Text>
              {busy ? <ActivityIndicator /> : <Switch value={sharingOn} onValueChange={(v) => void toggleSharing(v)} disabled={status?.supported === false} />}
            </View>
            {status?.supported === false ? (
              <Text style={fs.muted}>This version of the app can't share location yet: install the latest build from TestFlight.</Text>
            ) : sharingOn ? (
              <>
                <Text style={fs.muted}>
                  The household sees which saved place you're at and when you arrived or left, and your latest position.
                  {myTrail > 0 ? ` Your trail (every position) is kept ${myTrail} days.` : " Only the latest position is kept, no trail."}
                  {status?.supported && status.background !== "granted" ? " Choose “Always” for Home Hub in iPhone Settings → Location, or it only updates while the app is open." : ""}
                </Text>
                <Text style={[fs.label, { marginTop: 6 }]}>Keep my trail</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {([0, 7, 30, 90] as const).map((d) => {
                    const on = myTrail === d;
                    return (
                      <Pressable key={d} onPress={() => void changeTrail(d)} disabled={busy} style={[formStyles.chip, on && formStyles.chipOn]}>
                        <Text style={[formStyles.chipText, on && formStyles.chipTextOn]}>{d ? `${d} days` : "Off"}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            ) : (
              <Text style={fs.muted}>Off: nobody sees where you are. Turning it on asks iPhone for “Always” location so arrivals are noticed with the app closed.</Text>
            )}
          </View>

          <Text style={[fs.label, { marginLeft: 4 }]}>Where everyone is</Text>
          <View style={[fs.card, { gap: 0, paddingVertical: 4 }]}>
            {people.length === 0 && <Text style={[fs.muted, { paddingVertical: 10 }]}>Nobody yet.</Text>}
            {people.map((p, i) => (
              <View key={p.personId} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: "#f0f0f0" }}>
                <Ionicons name={p.placeName ? "location" : p.sharing === "ON" ? "navigate-outline" : "eye-off-outline"} size={20} color={p.sharing === "ON" ? ACCENT : "#bbb"} />
                <View style={{ flex: 1 }}>
                  <Text style={[fs.text, { fontWeight: "600" }]}>{p.name}</Text>
                  <Text style={fs.muted}>{p.text}</Text>
                </View>
                {p.trailDays > 0 && (
                  <Pressable onPress={() => setTrailFor({ personId: p.personId, name: p.name })} hitSlop={8} accessibilityLabel={`${p.name}'s day`}>
                    <Ionicons name="trail-sign-outline" size={20} color={ACCENT} />
                  </Pressable>
                )}
                {p.position && (
                  <Pressable onPress={() => void Linking.openURL(p.position!.mapsUrl)} hitSlop={8} accessibilityLabel={`${p.name} on the map`}>
                    <Ionicons name="map-outline" size={20} color={ACCENT} />
                  </Pressable>
                )}
              </View>
            ))}
          </View>

          <Text style={[fs.label, { marginLeft: 4 }]}>Saved places</Text>
          {places.length === 0 ? (
            <View style={fs.card}>
              <Text style={fs.text}>No places yet.</Text>
              <Text style={fs.muted}>Add home, work, daycare, the stores you go to: the phones notice arriving and leaving them.</Text>
            </View>
          ) : (
            <View style={[fs.card, { gap: 0, paddingVertical: 4 }]}>
              {places.map((p, i) => (
                <Pressable
                  key={p.id}
                  onPress={() => setEditing(p)}
                  style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11, borderTopWidth: i ? 1 : 0, borderTopColor: "#f0f0f0" }, pressed && fs.pressed]}
                >
                  <Ionicons name="pin-outline" size={20} color={ACCENT} />
                  <View style={{ flex: 1 }}>
                    <Text style={[fs.text, { fontSize: 16 }]}>{p.name}</Text>
                    <Text style={fs.muted} numberOfLines={1}>
                      {[p.kind ? PLACE_KIND_LABELS[p.kind as PlaceKind] : null, `${p.radiusMeters} m`, p.address].filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color="#bbb" />
                </Pressable>
              ))}
            </View>
          )}
        </ScrollView>
      )}

      <PlaceFormModal place={editing === "new" ? null : editing} visible={editing !== null} onClose={() => setEditing(null)} onSaved={placesChanged} />
      <TrailDayModal target={trailFor} onClose={() => setTrailFor(null)} />
    </SafeAreaView>
  );
}

function PlaceFormModal({ place, visible, onClose, onSaved }: { place: Place | null; visible: boolean; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PlaceKind | null>(null);
  const [radius, setRadius] = useState(DEFAULT_RADIUS_METERS);
  const [address, setAddress] = useState("");
  const [point, setPoint] = useState<{ latitude: number; longitude: number } | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [here, setHere] = useState<{ latitude: number; longitude: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const typing = useRef(false);

  useEffect(() => {
    if (!visible) return;
    setName(place?.name ?? "");
    setKind((place?.kind as PlaceKind) ?? null);
    setRadius(place?.radiusMeters ?? DEFAULT_RADIUS_METERS);
    setAddress(place?.address ?? "");
    setPoint(place ? { latitude: place.latitude, longitude: place.longitude } : null);
    setQuery("");
    setResults([]);
    typing.current = false;
    // Where the phone is, to rank nearby search results first (only when location is already allowed).
    void knownPosition().then(setHere);
  }, [visible, place]);

  useEffect(() => {
    if (!typing.current || query.trim().length < 3) {
      setResults([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      searchPlaces(query, here, ctrl.signal)
        .then(setResults)
        .catch(() => {});
    }, 400);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query, here]);

  async function fillMyLocation() {
    setBusy(true);
    try {
      const p = await currentPosition();
      if (typeof p === "string") return Alert.alert("Location", p);
      setPoint({ latitude: p.latitude, longitude: p.longitude });
      setAddress("");
    } catch (e: any) {
      Alert.alert("Location", e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }

  function pick(r: GeocodeResult) {
    typing.current = false;
    setResults([]);
    setQuery("");
    setPoint({ latitude: r.latitude, longitude: r.longitude });
    setAddress(r.label);
    if (!name.trim()) setName(shortLabel(r.label));
  }

  async function save() {
    if (!name.trim()) return Alert.alert("Give the place a name");
    if (!point) return Alert.alert("Pick where it is", "Search for the address, or use your current location.");
    setBusy(true);
    const r = await callOp("save_place", { ...(place ? { id: place.id } : {}), name: name.trim(), kind, radiusMeters: radius, address: address || null, ...point });
    setBusy(false);
    if ("error" in r) return Alert.alert("Couldn't save", r.error);
    await onSaved();
    onClose();
  }

  function remove() {
    if (!place) return;
    Alert.alert(`Delete ${place.name}?`, "The phones stop watching it. Past arrivals and departures stay until they expire.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const r = await callOp("delete_place", { id: place.id });
          if ("error" in r) return Alert.alert("Couldn't delete", r.error);
          await onSaved();
          onClose();
        },
      },
    ]);
  }

  const st = formStyles;
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={st.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={st.header}>
          <Pressable onPress={onClose} disabled={busy}>
            <Text style={st.cancel}>Cancel</Text>
          </Pressable>
          <Text style={st.headerTitle}>{place ? "Edit place" : "New place"}</Text>
          <Pressable onPress={save} disabled={busy}>
            {busy ? <ActivityIndicator /> : <Text style={st.save}>{place ? "Save" : "Add"}</Text>}
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={st.body} keyboardShouldPersistTaps="handled">
          <Text style={st.label}>Where</Text>
          <TextInput
            style={st.input}
            value={query}
            onChangeText={(v) => {
              typing.current = true;
              setQuery(v);
            }}
            placeholder="Search an address or a store (e.g. Target)"
            placeholderTextColor="#aaa"
            autoCorrect={false}
          />
          {results.map((r) => (
            <Pressable key={`${r.latitude},${r.longitude}`} onPress={() => pick(r)} style={({ pressed }) => [{ paddingVertical: 8 }, pressed && fs.pressed]}>
              <Text style={fs.text} numberOfLines={2}>
                {r.label}
              </Text>
            </Pressable>
          ))}
          <Pressable onPress={() => void fillMyLocation()} disabled={busy} style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6 }}>
            <Ionicons name="locate-outline" size={18} color={ACCENT} />
            <Text style={fs.link}>Use where I am now</Text>
          </Pressable>
          {point ? (
            <Text style={st.hint}>
              {address || "Current location"} ({point.latitude.toFixed(5)}, {point.longitude.toFixed(5)})
            </Text>
          ) : (
            <Text style={st.hint}>Not set yet.</Text>
          )}

          <Text style={st.label}>Name</Text>
          <TextInput style={st.input} value={name} onChangeText={setName} placeholder="e.g. Work, Target Mueller" placeholderTextColor="#aaa" editable={!busy} />

          <Text style={st.label}>Kind</Text>
          <View style={st.chipRow}>
            {PLACE_KINDS.map((k) => (
              <Pressable key={k} onPress={() => setKind(kind === k ? null : k)} style={[st.chip, kind === k && st.chipOn]}>
                <Text style={[st.chipText, kind === k && st.chipTextOn]}>{PLACE_KIND_LABELS[k]}</Text>
              </Pressable>
            ))}
          </View>

          <Text style={st.label}>Size</Text>
          <View style={st.chipRow}>
            {RADII.map((r) => (
              <Pressable key={r} onPress={() => setRadius(r)} style={[st.chip, radius === r && st.chipOn]}>
                <Text style={[st.chipText, radius === r && st.chipTextOn]}>{r} m</Text>
              </Pressable>
            ))}
          </View>
          <Text style={st.hint}>How far around the point counts as being there. 150 m fits most places; bigger for a large campus.</Text>

          {place && (
            <Pressable onPress={remove} style={[st.deleteBtn, { marginTop: 24 }]}>
              <Text style={[st.deleteText, { color: DANGER }]}>Delete place</Text>
            </Pressable>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// react-native-webview is a native module: older builds may not have it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function loadWebView(): any | null {
  try {
    const native = TurboModuleRegistry.get("RNCWebViewModule") ?? NativeModules.RNCWebViewModule ?? NativeModules.RNCWebView;
    if (!native) return null;
    return require("react-native-webview").WebView;
  } catch {
    return null;
  }
}

function shiftDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

/** One person's day: the trail on a map, the places they arrived at / left, the distance. */
function TrailDayModal({ target, onClose }: { target: { personId: string; name: string; day?: string } | null; onClose: () => void }) {
  const WebView = loadWebView();
  const [day, setDay] = useState<string | null>(null);
  const [data, setData] = useState<OpResultOf<"get_location_trail"> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDay(target?.day ?? null);
    setData(null);
    setError(null);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    void callOp("get_location_trail", { personName: target.personId, ...(day ? { day } : {}) }).then((r) => {
      if (cancelled) return;
      if ("error" in r) setError(r.error);
      else {
        setError(null);
        setData(r.result);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [target, day]);

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: data?.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const current = data?.day ?? day ?? today;
  const pins = (data?.visits ?? [])
    .filter((v) => v.kind === "ENTER" && v.latitude != null && v.longitude != null)
    .map((v) => ({ latitude: v.latitude!, longitude: v.longitude!, label: `${v.placeName} · ${v.time}` }));
  const label = new Date(`${current}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const st = formStyles;

  return (
    <Modal visible={!!target} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={st.screen}>
        <View style={st.header}>
          <Pressable onPress={onClose}>
            <Text style={st.cancel}>Close</Text>
          </Pressable>
          <Text style={st.headerTitle}>{target?.name || data?.name || "Day"}</Text>
          <View style={{ width: 40 }} />
        </View>
        <View style={[fs.rowBetween, { paddingHorizontal: 20, paddingVertical: 8 }]}>
          <Pressable onPress={() => setDay(shiftDay(current, -1))} hitSlop={10} accessibilityLabel="Day before">
            <Ionicons name="chevron-back" size={22} color={ACCENT} />
          </Pressable>
          <Text style={[fs.text, { fontWeight: "600" }]}>{label}</Text>
          <Pressable onPress={() => current < today && setDay(shiftDay(current, 1))} hitSlop={10} accessibilityLabel="Day after" disabled={current >= today}>
            <Ionicons name="chevron-forward" size={22} color={current >= today ? "#ddd" : ACCENT} />
          </Pressable>
        </View>
        {error ? (
          <Text style={[fs.empty, { padding: 20 }]}>{error}</Text>
        ) : !data ? (
          <View style={fs.center}>
            <ActivityIndicator />
          </View>
        ) : (
          <ScrollView contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 60 }}>
            {data.trailDays === 0 && <Text style={fs.muted}>{data.name} doesn't keep a trail: only arrivals and departures are known.</Text>}
            <View style={{ height: 360, borderRadius: 12, overflow: "hidden", backgroundColor: "#eee" }}>
              {WebView ? (
                <WebView originWhitelist={["*"]} source={{ html: trailMapHtml(data.points, pins, data.timeZone) }} style={{ flex: 1 }} />
              ) : (
                <View style={fs.center}>
                  <Text style={fs.muted}>Update the app to see the map.</Text>
                </View>
              )}
            </View>
            <Text style={fs.muted}>
              {data.points.length} position{data.points.length === 1 ? "" : "s"} · {data.km} km
            </Text>
            <View style={[fs.card, { gap: 0, paddingVertical: 4 }]}>
              {data.visits.length === 0 && <Text style={[fs.muted, { paddingVertical: 10 }]}>No arrivals or departures this day.</Text>}
              {data.visits.map((v, i) => (
                <View key={`${v.at}-${v.kind}`} style={{ flexDirection: "row", gap: 12, paddingVertical: 9, borderTopWidth: i ? 1 : 0, borderTopColor: "#f0f0f0" }}>
                  <Text style={[fs.muted, { width: 92 }]}>{v.time}</Text>
                  <Text style={[fs.text, { flex: 1 }]}>
                    {v.kind === "ENTER" ? "Arrived at" : "Left"} {v.placeName}
                  </Text>
                </View>
              ))}
            </View>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}
