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
