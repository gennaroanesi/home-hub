import { describe, expect, it } from "vitest";

import { buildFloorSvg } from "./floorplan";
import { controllable, deviceActions, devicesInRoom, deviceState, deviceStatus, knownAreas, litRooms, unmatchedAreas, withLive } from "./room-devices";

const rooms = [
  { id: "liv", name: "Living Room" },
  { id: "pri", name: "Primary bedroom", haArea: "Master Bedroom" },
  { id: "clo", name: "Primary closet", parentRoomId: "pri" },
  { id: "gar", name: "Garage" },
];
const st = (state: string, attributes: Record<string, unknown> = {}) => JSON.stringify({ state, attributes });
const devices = [
  { id: "1", entityId: "light.lamp", friendlyName: "Lamp", domain: "light", area: "living room", lastState: st("on", { brightness: 128 }) },
  { id: "2", entityId: "climate.hvac", friendlyName: "Thermostat", domain: "climate", area: "Living Room", isPinned: true, lastState: st("heat", { current_temperature: 70.6, temperature: 68 }) },
  { id: "3", entityId: "switch.cam_overlay", domain: "switch", area: "Living Room", lastState: st("on") },
  { id: "4", entityId: "light.bed", friendlyName: "Bed lamp", domain: "light", area: "Master Bedroom", lastState: st("off") },
  { id: "5", entityId: "light.closet", friendlyName: "Closet light", domain: "light", area: "Primary closet", lastState: st("on") },
  { id: "6", entityId: "lock.side", friendlyName: "Side door", domain: "lock", area: "Mudroom", isPinned: true, lastState: st("unlocked") },
];

describe("devices on the map", () => {
  it("puts a room's devices in it by its HA area, else its name, closets included; lights first, unpinned noise left out", () => {
    expect(devicesInRoom("liv", rooms, devices).map((d) => d.id)).toEqual(["1", "2"]);
    expect(devicesInRoom("pri", rooms, devices).map((d) => d.id)).toEqual(["4", "5"]);
    expect(devicesInRoom("gar", rooms, devices)).toEqual([]);
  });

  it("lists areas no room stands for, and every area for the picker", () => {
    expect(unmatchedAreas(rooms, devices)).toEqual([{ area: "Mudroom", count: 1 }]);
    expect(knownAreas(devices)).toEqual(["living room", "Master Bedroom", "Mudroom", "Primary closet"]);
  });

  it("reads each kind of state, and offers the right control", () => {
    expect(deviceStatus("light", deviceState(devices[0]))).toEqual({ label: "On · 50%", tone: "on", on: true });
    expect(deviceStatus("climate", deviceState(devices[1])).label).toBe("71° → 68° heat");
    expect(deviceStatus("lock", deviceState(devices[5]))).toMatchObject({ label: "Unlocked", tone: "warn" });
    expect(deviceStatus("light", { state: "unavailable" }).tone).toBe("muted");
    expect(deviceStatus("light", null).label).toBe("No data");
    expect(deviceActions("light", { state: "on" })).toEqual([{ label: "Turn off", service: "turn_off" }]);
    expect(deviceActions("lock", { state: "unlocked" })).toEqual([{ label: "Lock", service: "lock" }]);
    expect(deviceActions("climate", { state: "heat" })).toEqual([]);
  });

  it("lights rooms with a light on, live state winning over the synced one", () => {
    expect(litRooms(rooms, devices)).toEqual(["liv", "clo"]);
    const live = { "light.lamp": { state: "off" }, "light.bed": { state: "on" } };
    expect(litRooms(rooms, devices, live)).toEqual(["pri", "clo"]);
    expect(withLive(devices[0], live)?.state).toBe("off");
    const svg = buildFloorSvg([{ id: "liv", name: "Living Room", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }], { lit: ["liv"] });
    expect(svg).toContain('class="room kind-room lit"');
  });
});

describe("controllable", () => {
  it("treats a missing sensitivity as read-only", () => {
    expect(controllable({ sensitivity: null })).toBe(false);
    expect(controllable({})).toBe(false);
    expect(controllable({ sensitivity: "READ_ONLY" })).toBe(false);
    expect(controllable({ sensitivity: "LOW" })).toBe(true);
    expect(controllable({ sensitivity: "HIGH" })).toBe(true);
  });
});
