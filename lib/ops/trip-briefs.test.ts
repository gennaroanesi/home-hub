/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import type { OpContext } from "./context";
import { runOp } from "./registry";

function table(rows: any[]) {
  return {
    list: async ({ filter }: any = {}) => ({
      data: rows.filter((r) => !filter || Object.entries(filter).every(([k, v]: [string, any]) => r[k] === v.eq)),
      nextToken: null,
    }),
    get: async ({ id }: any) => ({ data: rows.find((r) => r.id === id) ?? null }),
  };
}

const ctx: OpContext = {
  client: {
    models: {
      homeTrip: table([{ id: "t1", name: "Panama", startDate: "2026-12-12" }]),
      homeTripLeg: table([{ id: "l1", tripId: "t1", mode: "COMMERCIAL_FLIGHT", airline: "AA", flightNumber: "123", departAt: "2026-12-12T14:05", fromLocation: { airportCode: "AUS" }, toLocation: { airportCode: "PTY" }, confirmationCode: "XYZ" }]),
      homeTripReservation: table([{ id: "h1", tripId: "t1", type: "HOTEL", name: "Casa Casco", startAt: "2026-12-12T15:00", endAt: "2026-12-15T11:00" }]),
      homeChecklist: table([
        { id: "c1", entityType: "TRIP", entityId: "t1", name: "Packing", sortOrder: 0 },
        { id: "c2", entityType: "TRIP", entityId: "t1", name: "Old", isArchived: true },
      ]),
      homeChecklistItem: table([
        { id: "i1", checklistId: "c1", text: "Passports", isDone: false, sortOrder: 0 },
        { id: "i2", checklistId: "c1", text: "Chargers", isDone: true, sortOrder: 1 },
        { id: "i3", checklistId: "c2", text: "Ignored", isDone: false },
      ]),
    },
  },
  storage: { storeFromUrl: async () => "", copyUpload: async () => "" },
  actor: { via: "api" },
};

describe("trip, flight and hotel briefs", () => {
  it("what's still unchecked on the trip, as the last-look text", async () => {
    const out: any = await runOp(ctx, "get_trip_checklist_status", { tripId: "t1", lead: "5 hours" });
    expect(out.result).toMatchObject({ openCount: 1, lists: [{ name: "Packing", open: ["Passports"], done: 1 }] });
    expect(out.result.text).toBe("Last look before Panama: you leave in about 5 hours. Still unchecked:\n*Packing*\n• Passports");
  });

  it("a flight and a hotel, ready to send; a missing one says so", async () => {
    const flight: any = await runOp(ctx, "get_flight_brief", { legId: "l1" });
    expect(flight.result).toMatchObject({ tripName: "Panama", confirmationCode: "XYZ", departs: "Sat, Dec 12, 2:05 PM" });
    expect(flight.result.text).toMatch(/^✈️ \*AA 123 AUS → PTY\* \(Panama\)/);
    expect(flight.result.text).toMatch(/check in/);
    const hotel: any = await runOp(ctx, "get_hotel_brief", { reservationId: "h1" });
    expect(hotel.result.text).toMatch(/^🏨 \*Casa Casco\* \(Panama\)\nCheck-in Sat, Dec 12, 3:00 PM · check-out Tue, Dec 15, 11:00 AM/);
    const missing: any = await runOp(ctx, "get_flight_brief", { legId: "{{legId}}" });
    expect(missing.error).toMatch(/No trip leg/);
  });
});
