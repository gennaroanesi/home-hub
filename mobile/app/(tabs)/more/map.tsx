// House map, the native twin of /map for looking things up: pick a floor,
// tap a room on the to-scale plan (lib/floorplan.ts draws the same SVG as
// the web, here in a WebView you can pinch to zoom) or in the room list,
// and see its size, the closets inside it and what's stored there
// (list_inventory by room, closets included). The floor and room live in
// the route params (?floor ?room), like the web. Drawing rooms, importing
// and exporting plans stay on the web (the Edit button opens it). Builds
// without react-native-webview show the room list only.
// Home Assistant devices show in their room (lib/room-devices.ts: the room's
// HA area, else its name), with live state straight from HA when the phone
// has it set up (More → Home devices) and on / off controls
// (lib/ha-actions.ts); rooms with a light on are drawn warm.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, NativeModules, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TurboModuleRegistry, View, useWindowDimensions } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { SafeAreaView } from "react-native-safe-area-context";

import { getClient } from "../../../lib/amplify";
import { fetchAllStates, loadActiveHaConfig, type ActiveHaConfig } from "../../../lib/ha";
import { runHaAction } from "../../../lib/ha-actions";
import { deviceActions, deviceName, devicesInRoom, deviceStatus, litRooms, withLive, type DeviceTone, type HaState } from "../../../../lib/room-devices";
import { callOp } from "../../../lib/ops";
import { webUrl } from "../../../lib/web-api";
import { ScreenHeader } from "../../../components/ScreenHeader";
import { HeaderButton, fs, ACCENT, Chip, type OpResultOf } from "../../../components/finance/ui";
import { NotesText } from "../../../components/NotesField";
import { listAllPages } from "../../../../lib/list-all";
import { buildFloorSvg, roomAndDescendants, roomOutline, roomSummary, SITE_KINDS } from "../../../../lib/floorplan";
import { INVENTORY_STATUS_LABELS, type InventoryStatus } from "../../../../lib/inventory";
import type { Schema } from "../../../../amplify/data/resource";

type Floor = Schema["homeFloor"]["type"];
type Room = Schema["homeRoom"]["type"];
type Item = OpResultOf<"list_inventory">["items"][number];
type Device = Schema["homeDevice"]["type"];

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

/** The plan, with a tap on a room posted back (and drawn selected / lit here, so the page never reloads). */
function mapDocument(svg: string, selected: string | null, lit: string[]): string {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=6,user-scalable=yes">
<style>html,body{margin:0;background:#fff;-webkit-tap-highlight-color:transparent}svg{display:block;width:100%;height:auto}</style></head>
<body>${svg}<script>
function sel(id){document.querySelectorAll("g.room.selected").forEach(function(g){g.classList.remove("selected")});if(id){var g=document.querySelector('g.room[data-room-id="'+id+'"]');if(g)g.classList.add("selected")}}
function lit(ids){document.querySelectorAll("g.room").forEach(function(g){g.classList.toggle("lit",ids.indexOf(g.getAttribute("data-room-id"))>=0)})}
document.addEventListener("click",function(e){var g=e.target.closest&&e.target.closest("g.room");if(!g)return;var id=g.getAttribute("data-room-id");sel(id);window.ReactNativeWebView.postMessage(id)});
sel(${JSON.stringify(selected)});lit(${JSON.stringify(lit)});
</script></body></html>`;
}

export default function HouseMap() {
  const params = useLocalSearchParams<{ floor?: string; room?: string }>();
  const WebView = useMemo(loadWebView, []);
  const web = useRef<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const { width } = useWindowDimensions();
  const [floors, setFloors] = useState<Floor[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [devices, setDevices] = useState<Device[]>([]);
  // Straight from HA when the phone has it set up; else the synced state.
  const [ha, setHa] = useState<ActiveHaConfig | null>(null);
  const [live, setLive] = useState<Record<string, HaState>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const client = getClient();
    try {
      const [fl, rm, owned, dev] = await Promise.all([
        listAllPages<Floor>(client.models.homeFloor),
        listAllPages<Room>(client.models.homeRoom),
        callOp("list_inventory", { status: "OWNED", limit: 1000 }),
        listAllPages<Device>(client.models.homeDevice).catch(() => [] as Device[]),
      ]);
      setDevices(dev);
      void refreshLive();
      setFloors(fl.sort((a, b) => a.level - b.level));
      setRooms(rm);
      const byRoom: Record<string, number> = {};
      if (!("error" in owned)) for (const i of owned.result.items) if (i.roomId) byRoom[i.roomId] = (byRoom[i.roomId] ?? 0) + 1;
      setCounts(byRoom);
    } catch (err: any) {
      Alert.alert("Couldn't load the map", err?.message ?? String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Every entity's state from HA in one call (no-op when HA isn't set up on this phone). */
  async function refreshLive() {
    try {
      const cfg = await loadActiveHaConfig();
      setHa(cfg);
      if (!cfg) return;
      const next: Record<string, HaState> = {};
      for (const st of await fetchAllStates(cfg)) next[st.entity_id] = { state: st.state, attributes: st.attributes };
      setLive(next);
    } catch {
      /* keep the synced state */
    }
  }

  async function runDevice(d: Device, service: string) {
    if (!ha || !(await runHaAction(ha, d, service))) return;
    setTimeout(() => void refreshLive(), 400);
  }

  const floorId = floors.some((f) => f.id === params.floor) ? params.floor! : (floors[0]?.id ?? "");
  const floor = floors.find((f) => f.id === floorId) ?? null;
  const floorRooms = useMemo(() => rooms.filter((r) => r.floorId === floorId), [rooms, floorId]);
  const selected = params.room ? (rooms.find((r) => r.id === params.room) ?? null) : null;

  // Owned items per room, closets rolled into the room they open off (the web's badges).
  const badges = useMemo(() => {
    const out: Record<string, number> = {};
    for (const r of floorRooms) {
      let n = 0;
      for (const id of roomAndDescendants(r.id, rooms)) n += counts[id] ?? 0;
      if (n) out[r.id] = n;
    }
    return out;
  }, [floorRooms, rooms, counts]);

  const lit = useMemo(() => litRooms(floorRooms, devices, live), [floorRooms, devices, live]);
  useEffect(() => {
    web.current?.injectJavaScript(`lit(${JSON.stringify(lit)});true;`);
  }, [lit]);

  // Selection and lit rooms aren't baked into the SVG: the page toggles them, so a tap or a light doesn't reload the plan.
  const doc = useMemo(
    () =>
      mapDocument(
        buildFloorSvg(
          floorRooms.map((r) => ({ id: r.id, name: r.name, kind: r.kind, points: roomOutline(r.points), labelX: r.labelX, labelY: r.labelY })),
          { badges, title: floor?.name, lightOnly: true },
        ),
        params.room ?? null,
        lit,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [floorRooms, badges, floor?.name],
  );

  const selectRoom = (id: string | null, fromMap = false) => {
    router.setParams({ room: id ?? undefined } as Record<string, string>);
    if (!fromMap) web.current?.injectJavaScript(`sel(${JSON.stringify(id)});true;`);
  };

  // A tapped room on another floor (a parent link) switches floors too.
  const openRoom = (r: Room) => {
    if (r.floorId !== floorId) router.setParams({ floor: r.floorId, room: r.id });
    else selectRoom(r.id);
  };

  const listRooms = useMemo(
    () => floorRooms.filter((r) => !SITE_KINDS.has(r.kind ?? "") || r.kind === "YARD").sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name)),
    [floorRooms],
  );
  const mapHeight = Math.round((width - 32) * 0.85);

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <ScreenHeader title="House map" right={<HeaderButton icon="open-outline" onPress={() => void WebBrowser.openBrowserAsync(webUrl(`/map${floorId ? `?floor=${floorId}` : ""}`))} />} />
      {loading ? (
        <View style={fs.center}>
          <ActivityIndicator />
        </View>
      ) : floors.length === 0 ? (
        <Text style={fs.empty}>No floors yet. Import a floor plan or draw rooms on the web map.</Text>
      ) : (
        <ScrollView
          contentContainerStyle={fs.body}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load();
                await refreshLive();
                setRefreshing(false);
              }}
            />
          }
        >
          <View style={fs.chipRow}>
            {floors.map((f) => (
              <Chip key={f.id} label={f.name} on={f.id === floorId} onPress={() => router.setParams({ floor: f.id === floors[0]?.id ? undefined : f.id, room: undefined } as unknown as Record<string, string>)} />
            ))}
          </View>

          {WebView && floorRooms.length > 0 && (
            <View style={[styles.map, { height: mapHeight }]}>
              <WebView
                key={floorId}
                ref={web}
                originWhitelist={["*"]}
                source={{ html: doc }}
                style={{ flex: 1, backgroundColor: "#fff" }}
                javaScriptEnabled
                scalesPageToFit
                setBuiltInZoomControls
                setDisplayZoomControls={false}
                onMessage={(e: { nativeEvent: { data: string } }) => selectRoom(e.nativeEvent.data || null, true)}
              />
            </View>
          )}
          {WebView && floorRooms.length > 0 && <Text style={fs.muted}>Tap a room to see its devices and what's stored there · lights on in yellow · pinch to zoom</Text>}
          {floorRooms.length === 0 && <Text style={fs.muted}>No rooms on this floor yet.</Text>}

          {selected && (
            <RoomPanel
              room={selected}
              rooms={rooms}
              devices={devicesInRoom(selected.id, rooms, devices)}
              live={live}
              canControl={!!ha}
              onControl={runDevice}
              onSelect={openRoom}
              onClose={() => selectRoom(null)}
            />
          )}

          <View style={fs.card}>
            <Text style={fs.cardTitle}>Rooms</Text>
            {listRooms.map((r) => (
              <Pressable key={r.id} onPress={() => selectRoom(r.id)} style={({ pressed }) => [styles.roomRow, pressed && fs.pressed]}>
                <Text style={[fs.textFlex, r.id === selected?.id && { color: ACCENT, fontWeight: "600" }]}>
                  {r.parentRoomId ? "   " : ""}
                  {r.name}
                </Text>
                {!!badges[r.id] && <Text style={fs.muted}>{badges[r.id]}</Text>}
                <Ionicons name="chevron-forward" size={16} color="#ccc" />
              </Pressable>
            ))}
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const TONE: Record<DeviceTone, string> = { on: "#c98a00", off: "#999", warn: "#c44", ok: "#2e8b57", muted: "#bbb" };

function RoomPanel({
  room,
  rooms,
  devices,
  live,
  canControl,
  onControl,
  onSelect,
  onClose,
}: {
  room: Room;
  rooms: Room[];
  devices: Device[];
  live: Record<string, HaState>;
  canControl: boolean;
  onControl: (d: Device, service: string) => Promise<void>;
  onSelect: (r: Room) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setItems(null);
    void callOp("list_inventory", { status: "ALL", roomId: room.id, limit: 500 }).then((r) => {
      if (!live) return;
      // Still in the house: owned, wanted, or a draft to review in place (the web's panel).
      setItems("error" in r ? [] : r.result.items.filter((i) => i.status === "OWNED" || i.status === "WISHLIST" || i.status === "DRAFT").sort((a, b) => a.name.localeCompare(b.name)));
    });
    return () => {
      live = false;
    };
  }, [room.id]);

  const parent = room.parentRoomId ? rooms.find((r) => r.id === room.parentRoomId) : undefined;
  const children = rooms.filter((r) => r.parentRoomId === room.id);
  return (
    <View style={fs.card}>
      <View style={fs.rowBetween}>
        <Text style={[fs.cardTitle, { flex: 1 }]}>{room.name}</Text>
        <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Close room">
          <Ionicons name="close" size={20} color="#999" />
        </Pressable>
      </View>
      <Text style={fs.muted}>{roomSummary(room.kind, roomOutline(room.points))}</Text>
      {parent && (
        <Pressable onPress={() => onSelect(parent)} hitSlop={6}>
          <Text style={fs.link}>in {parent.name}</Text>
        </Pressable>
      )}
      {children.length > 0 && (
        <View style={fs.chipRow}>
          {children.map((c) => (
            <Chip key={c.id} label={c.name} onPress={() => onSelect(c)} />
          ))}
        </View>
      )}
      <Text style={fs.label}>Devices · {devices.length}</Text>
      {devices.length === 0 ? (
        <Text style={fs.muted}>None in Home Assistant area “{room.haArea?.trim() || room.name}”. Set the room's area on the web map.</Text>
      ) : (
        devices.map((d) => {
          const st = withLive(d, live);
          const status = deviceStatus(d.domain, st);
          const action = canControl ? deviceActions(d.domain, st)[0] : undefined;
          return (
            <View key={d.id} style={[fs.rowBetween, { paddingVertical: 3 }]}>
              <Ionicons
                name={d.domain === "light" ? (status.on ? "bulb" : "bulb-outline") : status.tone === "warn" ? "alert-circle-outline" : "ellipse-outline"}
                size={18}
                color={TONE[status.tone]}
              />
              <View style={{ flex: 1 }}>
                <Text style={fs.text} numberOfLines={1}>
                  {deviceName(d)}
                </Text>
                <Text style={[fs.muted, { color: TONE[status.tone] }]}>{status.label}</Text>
              </View>
              {action && (
                <Pressable
                  disabled={busy !== null}
                  onPress={async () => {
                    setBusy(d.id);
                    try {
                      await onControl(d, action.service);
                    } finally {
                      setBusy(null);
                    }
                  }}
                  style={({ pressed }) => [styles.action, status.on && styles.actionOn, (pressed || (busy !== null && busy !== d.id)) && fs.pressed]}
                >
                  {busy === d.id ? <ActivityIndicator size="small" /> : <Text style={[styles.actionText, status.on && { color: "#7a5500" }]}>{action.label}</Text>}
                </Pressable>
              )}
            </View>
          );
        })
      )}
      {devices.length > 0 && !canControl && <Text style={fs.muted}>Set up Home Assistant on More → Home devices to switch them from here.</Text>}

      <Text style={fs.label}>Stored here{items ? ` · ${items.length}` : ""}</Text>
      {!items ? (
        <ActivityIndicator />
      ) : items.length === 0 ? (
        <Text style={fs.muted}>Nothing recorded yet.</Text>
      ) : (
        items.map((i) => (
          <Pressable key={i.id} onPress={() => router.push(`/more/inventory/${i.id}` as any)} style={({ pressed }) => [{ paddingVertical: 3 }, pressed && fs.pressed]}>
            <Text style={fs.text}>
              {i.name}
              {(i.quantity ?? 1) > 1 && <Text style={fs.muted}> ×{i.quantity}</Text>}
              {(i.status === "WISHLIST" || i.status === "DRAFT") && <Text style={fs.muted}> ({INVENTORY_STATUS_LABELS[i.status as InventoryStatus]})</Text>}
            </Text>
            {(i.roomId !== room.id || !!i.location) && <Text style={fs.muted}>{[i.roomId !== room.id ? i.room : null, i.location].filter(Boolean).join(" · ")}</Text>}
          </Pressable>
        ))
      )}
      <Pressable onPress={() => router.push({ pathname: "/more/inventory/list", params: { title: room.name, roomId: room.id } } as any)} hitSlop={6}>
        <Text style={fs.link}>Open in inventory ›</Text>
      </Pressable>
      <NotesText content={room.notes} />
    </View>
  );
}

const styles = StyleSheet.create({
  map: { borderRadius: 10, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: "#ddd", backgroundColor: "#fff" },
  roomRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 7 },
  action: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: "#f0eeec", minWidth: 64, alignItems: "center" },
  actionOn: { backgroundColor: "#fdf0c4" },
  actionText: { fontSize: 13, fontWeight: "600", color: "#555" },
});
