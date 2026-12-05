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

/** A test send (send_test_reminder → the reminder sweep's `test` event). */
export type ReminderTestRequest = {
  reminderId: string;
  /** GROUP = the household (the WhatsApp group, everyone's phones); PERSON = one person. */
  targetKind: "GROUP" | "PERSON";
  personId?: string | null;
  channels: ReminderChannel[];
  /** Unsaved changes to try: prompt / message / blocks (parsed). */
  draft?: { prompt?: string | null; message?: string | null; blocks?: unknown; link?: string | null } | null;
  requestedBy?: string | null;
};

/** How a test reads when it goes out: marked, and saying so when it would have been skipped. */
export function testMessage(name: string, composed: { title: string; text: string; pushText?: string; link?: string | null; url?: string | null } | null) {
  if (!composed) {
    const text = `🧪 Test of "${name}": nothing would be sent right now (Janet decided there's nothing worth sending, or it has no content today).`;
    return { title: `Test: ${name}`, text, pushText: text };
  }
  return { ...composed, title: `Test: ${composed.title}`, text: `🧪 _Test of "${name}"_\n\n${composed.text}`, pushText: composed.pushText ? `🧪 ${composed.pushText}` : undefined };
}

/** One choice in the "Send a test" pickers (web reminder modal, phone reminder form). */
export type TestAudience = { key: string; label: string; to: string; channels: ReminderChannel[] };

/** Who a test can go to: the family group, every phone, or one person by WhatsApp / phone / email. */
export function testAudiences(household: DeliveryPerson[]): TestAudience[] {
  const out: TestAudience[] = [
    { key: "group:WHATSAPP", label: "Family WhatsApp group", to: "household", channels: ["WHATSAPP"] },
    { key: "group:PUSH", label: "Notification on everyone's phone", to: "household", channels: ["PUSH"] },
  ];
  for (const p of household) {
    const first = p.name.split(/\s+/)[0];
    out.push({ key: `${p.id}:WHATSAPP`, label: `Only ${first}, on WhatsApp`, to: p.name, channels: ["WHATSAPP"] });
    out.push({ key: `${p.id}:PUSH`, label: `Only ${first}'s phone (notification)`, to: p.name, channels: ["PUSH"] });
    if (p.email?.trim()) out.push({ key: `${p.id}:EMAIL`, label: `Only ${first}, by email`, to: p.name, channels: ["EMAIL"] });
  }
  return out;
}
