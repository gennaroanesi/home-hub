import { describe, expect, it } from "vitest";
import { emailHtml, planDelivery } from "./reminder-delivery";

const g = { id: "g", name: "Gennaro", email: "g@example.com" };
const c = { id: "c", name: "Cris", email: "c@example.com", notifyWhatsApp: false };
const kid = { id: "n", name: "Nicky" };

describe("planDelivery", () => {
  it("to a person: their defaults when no channels are picked (never email)", () => {
    expect(planDelivery({ targetKind: "PERSON", personId: "c" }, null, [g, c])).toEqual({ whatsapp: null, pushPersonIds: ["c"], emails: [] });
    expect(planDelivery({ targetKind: "PERSON", personId: "g" }, null, [g, c])).toEqual({ whatsapp: { target: "PERSON", personId: "g" }, pushPersonIds: ["g"], emails: [] });
  });

  it("picked channels are used as picked", () => {
    expect(planDelivery({ targetKind: "PERSON", personId: "c" }, ["EMAIL", "WHATSAPP"], [g, c])).toEqual({ whatsapp: { target: "PERSON", personId: "c" }, pushPersonIds: [], emails: ["c@example.com"] });
  });

  it("to the household: one group WhatsApp, everyone's phones, everyone's email that has one", () => {
    expect(planDelivery({ targetKind: "GROUP" }, ["WHATSAPP", "PUSH", "EMAIL"], [g, c, kid])).toEqual({
      whatsapp: { target: "GROUP" },
      pushPersonIds: ["g", "c", "n"],
      emails: ["g@example.com", "c@example.com"],
    });
  });

  it("a person no longer around gets nothing", () => {
    expect(planDelivery({ targetKind: "PERSON", personId: "zz" }, null, [g])).toEqual({ whatsapp: null, pushPersonIds: [], emails: [] });
  });
});

describe("emailHtml", () => {
  it("escapes, bolds *text*, links URLs and splits paragraphs", () => {
    const html = emailHtml("Week <plan>", "*Mon* dinner\n• HEB\n\nSee https://home.example/week", "https://home.example/week");
    expect(html).toContain("Week &lt;plan&gt;");
    expect(html).toContain("<strong>Mon</strong> dinner<br>• HEB");
    expect(html).toContain('<a href="https://home.example/week">https://home.example/week</a>');
    expect(html).toContain("Open in Home Hub");
  });
});

describe("testMessage", () => {
  it("marks a test, and says so when it would have been skipped", async () => {
    const { testMessage } = await import("./reminder-delivery");
    expect(testMessage("Morning summary", { title: "Morning summary", text: "*Good morning!*", pushText: "2 tasks" })).toMatchObject({
      title: "Test: Morning summary",
      text: '🧪 _Test of "Morning summary"_\n\n*Good morning!*',
      pushText: "🧪 2 tasks",
    });
    expect(testMessage("Your money heads-up", null).text).toMatch(/nothing would be sent right now/);
  });
});

describe("testAudiences", () => {
  it("the group, every phone, then each person by WhatsApp, phone and (with an address) email", async () => {
    const { testAudiences } = await import("./reminder-delivery");
    const list = testAudiences([
      { id: "g", name: "Gennaro Anesi", email: "g@x.com" },
      { id: "c", name: "Cristine" },
    ]);
    expect(list.map((a) => a.label)).toEqual([
      "Family WhatsApp group",
      "Notification on everyone's phone",
      "Only Gennaro, on WhatsApp",
      "Only Gennaro's phone (notification)",
      "Only Gennaro, by email",
      "Only Cristine, on WhatsApp",
      "Only Cristine's phone (notification)",
    ]);
    expect(list[2]).toMatchObject({ to: "Gennaro Anesi", channels: ["WHATSAPP"] });
  });
});
