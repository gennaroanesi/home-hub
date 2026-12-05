// A reminder's content as building blocks (`homeReminder.blocks`): an ordered
// list of sections, each optionally fed by one of Janet's read-only tools
// (any read op or list_/get_ tool) with its input. At send time the agent
// runs each enabled block's tool and Janet writes the message from the
// reminder's own prompt (`homeReminder.prompt`, the master prompt) and the
// sections: title, instructions, data. A `verbatim` block goes in exactly as
// its tool's `text` (money figures can't be reworded). Janet answers SKIP
// when the prompt's conditions say there's nothing worth sending.
//
// Nothing here is specific to one reminder: the morning summary and the
// week plan are just reminders with blocks and a prompt. Zod-free, so the
// phone uses it too.

export type ReminderBlock = {
  /** Stable within the reminder (for verbatim placement and the editors). */
  id: string;
  title: string;
  /** Janet tool that feeds it (read-only), or none for a section written from instructions alone. */
  tool?: string | null;
  /** The tool's input; string values may use {{today}}, {{today+N}} / {{today-N}} (household dates). */
  input?: Record<string, unknown> | null;
  /** How to write this section. */
  instructions?: string | null;
  /** Put the tool's `text` (or `lines`) in exactly, instead of having Janet write it. */
  verbatim?: boolean | null;
  /** false = kept but left out. */
  enabled?: boolean | null;
};

/** The stored value (AWSJSON: a string, or already parsed) → blocks; [] when unreadable. */
export function parseBlocks(raw: unknown): ReminderBlock[] {
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(v)) return [];
  const out: ReminderBlock[] = [];
  const ids = new Set<string>();
  v.forEach((b, i) => {
    if (!b || typeof b !== "object") return;
    const x = b as Record<string, unknown>;
    const title = typeof x.title === "string" ? x.title.trim() : "";
    const tool = typeof x.tool === "string" && x.tool.trim() ? x.tool.trim() : null;
    if (!title && !tool) return;
    let id = typeof x.id === "string" && x.id.trim() ? x.id.trim() : `b${i + 1}`;
    while (ids.has(id)) id = `${id}_`;
    ids.add(id);
    out.push({
      id,
      title: title || tool!,
      tool,
      input: x.input && typeof x.input === "object" && !Array.isArray(x.input) ? (x.input as Record<string, unknown>) : null,
      instructions: typeof x.instructions === "string" && x.instructions.trim() ? x.instructions.trim() : null,
      verbatim: x.verbatim === true ? true : null,
      enabled: x.enabled === false ? false : null,
    });
  });
  return out;
}

export const blockOn = (b: ReminderBlock) => b.enabled !== false;

/** A new block id not used in the list. */
export function newBlockId(blocks: ReminderBlock[], base = "b"): string {
  const used = new Set(blocks.map((b) => b.id));
  for (let n = blocks.length + 1; ; n++) if (!used.has(`${base}${n}`)) return `${base}${n}`;
}

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * What a reminder before a trip / flight / hotel fires for, as block-input
 * placeholders: {{tripId}}, {{legId}} (a flight), {{reservationId}} (a
 * hotel), {{lead}} (how long before, "5 hours").
 */
export type BlockVars = { tripId?: string | null; legId?: string | null; reservationId?: string | null; lead?: string | null };

/** A reminder target (lib/reminders.ts ReminderTarget: key "trip:…" / "leg:…" / "res:…") → its placeholders. */
export function targetVars(target: { key: string; tripId: string } | null | undefined, lead?: string | null): BlockVars {
  if (!target) return {};
  const [kind, id] = [target.key.slice(0, target.key.indexOf(":")), target.key.slice(target.key.indexOf(":") + 1)];
  return { tripId: target.tripId, legId: kind === "leg" ? id : null, reservationId: kind === "res" ? id : null, lead: lead ?? null };
}

/** Replace {{today}}, {{today+N}}, {{today-N}} and the target's placeholders ({{tripId}}…) in string values (deep). */
export function resolveBlockInput(input: Record<string, unknown> | null | undefined, today: string, vars: BlockVars = {}): Record<string, unknown> {
  const fill = (v: unknown): unknown => {
    if (typeof v === "string")
      return v
        .replace(/\{\{\s*today\s*(?:([+-])\s*(\d+))?\s*\}\}/g, (_, sign, n) => (sign ? addDays(today, (sign === "-" ? -1 : 1) * Number(n)) : today))
        .replace(/\{\{\s*(tripId|legId|reservationId|lead)\s*\}\}/g, (m, k: keyof BlockVars) => vars[k] ?? (k === "lead" ? "" : m));
    if (Array.isArray(v)) return v.map(fill);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
    return v;
  };
  return (fill(input ?? {}) as Record<string, unknown>) ?? {};
}

/** A block's tool result → the text a verbatim block puts in ('' = nothing to say). */
export function verbatimText(result: unknown): string {
  if (result == null) return "";
  if (typeof result === "string") return result.trim();
  if (typeof result === "object") {
    const r = result as Record<string, unknown>;
    if (typeof r.text === "string") return r.text.trim();
    if (Array.isArray(r.lines)) return r.lines.filter((l) => typeof l === "string").join("\n").trim();
  }
  return "";
}

export const SKIP = "SKIP";
const PUSH_PREFIX = "PUSH:";
const placeholder = (id: string) => `[[${id}]]`;

/** One block as gathered at send time. */
export type GatheredBlock = { block: ReminderBlock; data?: unknown; error?: string | null };

/**
 * The message Janet gets: the reminder, its prompt, a fixed message if any,
 * then each section with its instructions and data. Verbatim sections are
 * shown so Janet knows what they say, and placed with [[id]].
 */
export function composeRequest(args: { name: string; prompt?: string | null; message?: string | null; context?: string | null; today: string; blocks: GatheredBlock[] }): string {
  const parts: string[] = [`Reminder: ${args.name}`, `Today: ${args.today}`];
  if (args.context?.trim()) parts.push(`Context:\n${args.context.trim()}`);
  if (args.prompt?.trim()) parts.push(`Instructions:\n${args.prompt.trim()}`);
  if (args.message?.trim()) parts.push(`Fixed text to include:\n${args.message.trim()}`);
  if (args.blocks.length) {
    const sections = args.blocks.map(({ block, data, error }, i) => {
      const head = `### ${i + 1}. ${block.title}`;
      if (block.verbatim) {
        const text = verbatimText(data);
        return [
          head,
          text
            ? `Exact text, written by the app. Put the line ${placeholder(block.id)} alone where this section goes (under its title); it's replaced with this text, so don't repeat or reword it:\n${text}`
            : "Nothing to say today: leave this section out.",
          block.instructions ? `Notes: ${block.instructions}` : null,
        ]
          .filter(Boolean)
          .join("\n");
      }
      return [
        head,
        block.instructions ? `How: ${block.instructions}` : null,
        error ? `(Couldn't load: ${error})` : block.tool ? `Data (${block.tool}):\n${JSON.stringify(data ?? null)}` : null,
      ]
        .filter(Boolean)
        .join("\n");
    });
    parts.push(
      `Sections, in this order (leave out any with nothing worth saying; sections sharing a title are one section; the data is already loaded, look up more only if a section needs it):\n\n${sections.join("\n\n")}`,
    );
  }
  parts.push(
    `Answer with the message only. Then, on its own last line, "${PUSH_PREFIX} " and a one-line phone-notification summary (under 140 characters). If the instructions say there's nothing worth sending, answer only ${SKIP}.`,
  );
  return parts.join("\n\n");
}

/** Janet's answer → the message (verbatim sections put in) and the push line; null = skip. */
export function finishComposed(raw: string, blocks: GatheredBlock[]): { text: string; push: string | null } | null {
  let text = raw.trim();
  if (!text || /^SKIP\.?$/i.test(text)) return null;
  let push: string | null = null;
  const lines = text.split("\n");
  const pushAt = lines.findIndex((l) => l.trim().toUpperCase().startsWith(PUSH_PREFIX));
  if (pushAt >= 0) {
    push = lines[pushAt].trim().slice(PUSH_PREFIX.length).trim() || null;
    lines.splice(pushAt, 1);
    text = lines.join("\n").trim();
  }
  for (const { block, data } of blocks) {
    if (!block.verbatim) continue;
    const exact = verbatimText(data);
    const mark = placeholder(block.id);
    if (text.includes(mark)) text = text.split(mark).join(exact);
    else if (exact) text = `${text}\n\n*${block.title}*\n${exact}`;
  }
  text = text.replace(/\n{3,}/g, "\n\n").trim();
  return text ? { text, push } : null;
}

/**
 * A reminder with no prompt whose sections are all verbatim is just their
 * text, in order (a flight's details, the trip checklist): no need for Janet.
 * null when Janet has to write it; { text: "" } = nothing to send.
 */
export function verbatimOnly(args: { prompt?: string | null; message?: string | null; blocks: GatheredBlock[] }): { text: string; push: string | null } | null {
  if (args.prompt?.trim() || !args.blocks.length || args.blocks.some((g) => !g.block.verbatim)) return null;
  const parts = args.blocks.map((g) => verbatimText(g.data)).filter(Boolean);
  const text = [args.message?.trim(), ...parts].filter(Boolean).join("\n\n");
  const first = text.split("\n").find((l) => l.trim())?.replace(/\*/g, "").trim() ?? "";
  return { text, push: first ? first.slice(0, 140) : null };
}

/** The tools blocks are usually made of, for the editors' picker (any other read tool works too). */
export const BLOCK_TOOLS: { tool: string; label: string; hint: string; input?: Record<string, unknown> }[] = [
  { tool: "list_tasks", label: "Open tasks", hint: "Every open task with its due date" },
  { tool: "list_calendar_events", label: "Calendar events", hint: "Events in a date range", input: { startDate: "{{today}}", endDate: "{{today+1}}" } },
  { tool: "list_calendar_days", label: "Who's where", hint: "Office / home / PTO / care per person", input: { fromDate: "{{today}}", toDate: "{{today}}" } },
  { tool: "list_trips", label: "Trips", hint: "Upcoming and current trips with their legs" },
  { tool: "get_home_devices", label: "Home devices", hint: "Pinned Home Assistant devices and their state" },
  { tool: "get_weather_briefing", label: "Weather", hint: "Airport weather; a pilot's briefing when someone flies" },
  { tool: "get_pregnancy_status", label: "Pregnancy", hint: "How far along, care items due" },
  { tool: "list_reminders", label: "Reminders firing", hint: "Reminders that fire on a day", input: { firesOn: "today" } },
  { tool: "get_week_plan", label: "Week plan", hint: "The coming week: people, events, money, what needs a decision" },
  { tool: "get_money_brief", label: "Money heads-up", hint: "Due / late payments, dips, hot budget lines (exact text)", input: { ledger: "household" } },
  { tool: "get_finance_summary", label: "Finance summary", hint: "Balances, budget, upcoming payments" },
  { tool: "list_finance_schedules", label: "Scheduled payments", hint: "Bills and transfers coming up" },
  { tool: "get_trip_checklist_status", label: "Trip checklist", hint: "What's still unchecked on the trip (before a trip; exact text)", input: { tripId: "{{tripId}}", lead: "{{lead}}" } },
  { tool: "get_flight_brief", label: "Flight details", hint: "Times, confirmation, check-in nudge (before a flight; exact text)", input: { legId: "{{legId}}" } },
  { tool: "get_hotel_brief", label: "Hotel details", hint: "Check-in, confirmation (before a hotel; exact text)", input: { reservationId: "{{reservationId}}" } },
];

/** How a block reads in a list ("Weather · get_weather_briefing"). */
export function blockLabel(b: ReminderBlock): string {
  return [b.title, b.tool && b.tool !== b.title ? b.tool : null, b.verbatim ? "exact" : null, b.enabled === false ? "off" : null].filter(Boolean).join(" · ");
}
