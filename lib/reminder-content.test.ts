import { describe, expect, it } from "vitest";
import { flightText, hotelText, reminderTargets, wallClock } from "./reminder-content";

const TZ = "America/Chicago";
const trips = [{ id: "t1", name: "Miami → Panama", startDate: "2026-12-12", participantIds: ["g"] }, { id: "t2", name: "No legs", startDate: "2026-12-20" }];
const legs = [
  { id: "l1", tripId: "t1", mode: "COMMERCIAL_FLIGHT", departAt: "2026-12-12T14:05", arriveAt: "2026-12-12T16:48", fromLocation: { airportCode: "AUS", timezone: "America/Chicago" }, toLocation: { airportCode: "MIA", timezone: "America/New_York" }, airline: "AA", flightNumber: "1483", confirmationCode: "ABC123" },
  { id: "l2", tripId: "t1", mode: "CAR", departAt: "2026-12-12T10:00", fromLocation: { timezone: "America/Chicago" } },
];
const reservations = [{ id: "r1", tripId: "t1", type: "HOTEL", name: "Element Miami Airport", startAt: "2026-12-12T16:00", endAt: "2026-12-13T11:00", location: { city: "Miami", country: "United States", timezone: "America/New_York" }, confirmationCode: "80272069", notes: "Free shuttle" }];

describe("what a relative reminder fires for", () => {
  it("trips start at their first leg (in its own timezone), or 8am on the start date without legs", () => {
    const t = reminderTargets("TRIP", trips, legs, reservations, TZ);
    expect(t.map((x) => [x.key, x.at.toISOString(), x.participantIds])).toEqual([
      ["trip:t1", "2026-12-12T16:00:00.000Z", ["g"]],
      ["trip:t2", "2026-12-20T14:00:00.000Z", []],
    ]);
  });

  it("flights are flight legs only; hotels are hotel reservations, at local check-in time", () => {
    expect(reminderTargets("FLIGHT", trips, legs, reservations, TZ).map((x) => [x.key, x.at.toISOString(), x.label])).toEqual([["leg:l1", "2026-12-12T20:05:00.000Z", "AA 1483 AUS → MIA"]]);
    expect(reminderTargets("HOTEL", trips, legs, reservations, TZ).map((x) => [x.key, x.at.toISOString()])).toEqual([["res:r1", "2026-12-12T21:00:00.000Z"]]);
  });
});

describe("built-in flight and hotel messages", () => {
  it("show the local times as written, the confirmation and the notes", () => {
    expect(wallClock("2026-12-12T14:05")).toBe("Sat, Dec 12, 2:05 PM");
    expect(flightText(legs[0], "Miami → Panama").text).toBe(
      "✈️ *AA 1483 AUS → MIA* (Miami → Panama)\nDeparts Sat, Dec 12, 2:05 PM · arrives Sat, Dec 12, 4:48 PM\nConfirmation: ABC123\nOnline check-in should be open: check in and get the boarding pass.",
    );
    expect(hotelText(reservations[0], "Miami → Panama").text).toBe(
      "🏨 *Element Miami Airport* (Miami → Panama)\nCheck-in Sat, Dec 12, 4:00 PM · check-out Sun, Dec 13, 11:00 AM · Miami, United States\nConfirmation: 80272069\nFree shuttle",
    );
  });
});
