// Who a reminder goes to, on which channels (lib/reminders.ts). Pure: the
// reminder sweep runs the plan (WhatsApp outbound row, Expo push, SES email).
//
// - To a person: their WhatsApp DM, their phones, their email.
// - To the household: the WhatsApp group (one message), every household
//   member's phones, every household member's email.
// - Channels picked on the reminder are used as picked. None picked = each
//   person's defaults: WhatsApp unless notifyWhatsApp is off, phone
//   notifications unless notifyPush is off; never email (opt in per reminder).

import type { ReminderChannel } from "./reminders";

export type DeliveryPerson = {
  id: string;
  name: string;
  email?: string | null;
  notifyPush?: boolean | null;
  notifyWhatsApp?: boolean | null;
};

export type DeliveryPlan = {
  /** One WhatsApp message: to the group, or a DM to a person. */
  whatsapp: { target: "GROUP" } | { target: "PERSON"; personId: string } | null;
  /** People whose phones get a notification. */
  pushPersonIds: string[];
  /** Email addresses. */
  emails: string[];
};

export function planDelivery(
  target: { targetKind?: string | null; personId?: string | null },
  channels: ReminderChannel[] | null,
  household: DeliveryPerson[],
  people: DeliveryPerson[] = household,
): DeliveryPlan {
  const person = target.targetKind === "PERSON" && target.personId ? people.find((p) => p.id === target.personId) ?? null : null;
  const who = person ? [person] : target.targetKind === "PERSON" ? [] : household;
  const wants = (p: DeliveryPerson, c: ReminderChannel) =>
    channels ? channels.includes(c) : c === "WHATSAPP" ? p.notifyWhatsApp !== false : c === "PUSH" ? p.notifyPush !== false : false;

  const whatsapp = who.some((p) => wants(p, "WHATSAPP"))
    ? person
      ? ({ target: "PERSON", personId: person.id } as const)
      : ({ target: "GROUP" } as const)
    : null;
  return {
    whatsapp,
    pushPersonIds: who.filter((p) => wants(p, "PUSH")).map((p) => p.id),
    emails: [...new Set(who.filter((p) => wants(p, "EMAIL") && p.email?.trim()).map((p) => p.email!.trim()))],
  };
}

/** WhatsApp-style text (*bold*, • bullets) as a simple HTML email body. */
export function emailHtml(title: string, text: string, link?: string | null): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const body = esc(text)
    .replace(/\*([^*\n]+)\*/g, "<strong>$1</strong>")
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')
    .split(/\n{2,}/)
    .map((para) => `<p style="margin:0 0 12px">${para.replace(/\n/g, "<br>")}</p>`)
    .join("");
  return `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#2b2420;max-width:560px">
<h2 style="font-size:17px;margin:0 0 12px">${esc(title)}</h2>${body}${link ? `<p style="margin-top:16px"><a href="${esc(link)}">Open in Home Hub</a></p>` : ""}
<p style="color:#8a7f78;font-size:12px;margin-top:24px">Sent by Janet, Home Hub reminders.</p></body></html>`;
}
