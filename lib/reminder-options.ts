// Settings for a reminder's built-in content (`homeReminder.options`): what
// the morning summary includes, and how its money part decides what's worth
// saying. One schema for the web modal, the phone editor, Janet's
// save_reminder and the Lambdas that read it (reminder-sweep → daily-summary).
// Anything missing means the default, so an empty `{}` (or null) is the
// summary as it always was.

export const SUMMARY_SECTIONS = ["baby", "today", "comingUp", "home", "weather", "reminders"] as const;
export type SummarySection = (typeof SUMMARY_SECTIONS)[number];

export const SUMMARY_SECTION_LABELS: Record<SummarySection, string> = {
  baby: "Baby (pregnancy, care items)",
  today: "Today (tasks, events, who's where)",
  comingUp: "Coming up (trips, events in the next 3 days)",
  home: "Home (doors, garage, appliances)",
  weather: "Weather",
  reminders: "Today's reminders",
};

export const MONEY_DEFAULTS = {
  household: true,
  personal: true,
  due: true,
  late: true,
  lowBalance: true,
  lowWithinDays: 14,
  hotLines: true,
  hotShare: 0.9,
} as const;

export type MoneyOptions = { -readonly [K in keyof typeof MONEY_DEFAULTS]: (typeof MONEY_DEFAULTS)[K] extends boolean ? boolean : number };

export const MONEY_OPTION_LABELS: Record<Exclude<keyof MoneyOptions, "lowWithinDays" | "hotShare">, string> = {
  household: "Household money in the group message",
  personal: "Private heads-up to each adult about their own money",
  due: "Payments due today / tomorrow",
  late: "Payments past their date with none seen",
  lowBalance: "Balance dipping under its buffer",
  hotLines: "Budget lines over or running hot",
};

/** Stored options. Every key is optional: missing = the default. */
export type MorningSummaryOptions = {
  sections?: Partial<Record<SummarySection, boolean>>;
  money?: Partial<MoneyOptions>;
};
export type ReminderOptions = MorningSummaryOptions;
/** A change to the options: only the keys passed change, null = back to the default. */
export type ReminderOptionsPatch = {
  sections?: Partial<Record<SummarySection, boolean | null>>;
  money?: { [K in keyof MoneyOptions]?: MoneyOptions[K] | null };
};

export const CONTENT_KINDS_WITH_OPTIONS = ["MORNING_SUMMARY"] as const;

/** The stored value (AWSJSON comes back as a string, or already parsed) → options, {} when unreadable. */
export function parseReminderOptions(raw: unknown): ReminderOptions {
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return {};
    }
  }
  if (!v || typeof v !== "object") return {};
  const src = v as { sections?: Record<string, unknown>; money?: Record<string, unknown> };
  const out: ReminderOptions = {};
  const sections: Partial<Record<SummarySection, boolean>> = {};
  for (const k of SUMMARY_SECTIONS) if (typeof src.sections?.[k] === "boolean") sections[k] = src.sections[k] as boolean;
  if (Object.keys(sections).length) out.sections = sections;
  const money: Partial<MoneyOptions> = {};
  for (const k of Object.keys(MONEY_DEFAULTS) as (keyof MoneyOptions)[]) {
    const x = src.money?.[k];
    if (typeof x !== typeof MONEY_DEFAULTS[k]) continue;
    if (k === "lowWithinDays" && !(Number.isInteger(x) && (x as number) >= 1 && (x as number) <= 60)) continue;
    if (k === "hotShare" && !((x as number) >= 0.5 && (x as number) <= 1)) continue;
    (money as Record<string, unknown>)[k] = x;
  }
  if (Object.keys(money).length) out.money = money;
  return out;
}

export function sectionOn(o: ReminderOptions | null | undefined, s: SummarySection): boolean {
  return o?.sections?.[s] !== false;
}

export function moneyOptions(o: ReminderOptions | null | undefined): MoneyOptions {
  return { ...MONEY_DEFAULTS, ...Object.fromEntries(Object.entries(o?.money ?? {}).filter(([, v]) => v !== undefined)) } as MoneyOptions;
}

/** Merge a patch into stored options: a section / money key set to null goes back to its default; a null patch resets everything. */
export function mergeReminderOptions(base: ReminderOptions, patch: ReminderOptionsPatch | null): ReminderOptions {
  if (patch === null) return {};
  const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
  const sections = clean({ ...(base.sections ?? {}), ...(patch.sections ?? {}) }) as NonNullable<ReminderOptions["sections"]>;
  const money = clean({ ...(base.money ?? {}), ...(patch.money ?? {}) }) as NonNullable<ReminderOptions["money"]>;
  return { ...(Object.keys(sections).length ? { sections } : {}), ...(Object.keys(money).length ? { money } : {}) };
}

/** What the options change, in words ("no Weather, money: personal off, dip within 7 days"); "" = all defaults. */
export function describeOptions(o: ReminderOptions | null | undefined): string {
  if (!o) return "";
  const parts: string[] = [];
  const off = SUMMARY_SECTIONS.filter((s) => o.sections?.[s] === false);
  if (off.length) parts.push(`without ${off.map((s) => SUMMARY_SECTION_LABELS[s].split(" (")[0]).join(", ")}`);
  const m = moneyOptions(o);
  const moneyBits: string[] = [];
  for (const k of Object.keys(MONEY_OPTION_LABELS) as (keyof typeof MONEY_OPTION_LABELS)[]) if (!m[k]) moneyBits.push(`${k} off`);
  if (m.lowWithinDays !== MONEY_DEFAULTS.lowWithinDays) moneyBits.push(`dips within ${m.lowWithinDays} days`);
  if (m.hotShare !== MONEY_DEFAULTS.hotShare) moneyBits.push(`hot at ${Math.round(m.hotShare * 100)}%`);
  if (moneyBits.length) parts.push(`money: ${moneyBits.join(", ")}`);
  return parts.join("; ");
}

/** The patch that makes stored options exactly `o` (every key set: off / changed values, null for defaults), for editors that save the whole form. */
export function fullOptionsPatch(o: ReminderOptions): ReminderOptionsPatch {
  const m = moneyOptions(o);
  return {
    sections: Object.fromEntries(SUMMARY_SECTIONS.map((s) => [s, o.sections?.[s] === false ? false : null])),
    money: Object.fromEntries((Object.keys(MONEY_DEFAULTS) as (keyof MoneyOptions)[]).map((k) => [k, m[k] === MONEY_DEFAULTS[k] ? null : m[k]])),
  };
}
