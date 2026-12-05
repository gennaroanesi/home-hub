// One-off: the morning summary and the week plan become ordinary reminders
// made of sections (blocks) and a prompt (lib/reminder-blocks.ts), each
// adult's private money heads-up becomes their own reminder, and the
// reminders using the trip checklist / flight / hotel built-ins get the
// matching exact section instead. The wording is
// what the old daily-summary / week-review Lambdas said, moved into the data,
// where it's edited from now on (web / phone reminder editor, or Janet).
//
//   npx tsx scripts/migrate-reminder-blocks.ts            # show what it would save
//   npx tsx scripts/migrate-reminder-blocks.ts --apply    # save through the API
//
// Goes through the live API's save_reminder / list_reminders (HOME_HUB_API,
// default https://home.cristinegennaro.com/api/v1/tools), so the op's rules
// apply. Safe to run twice: a reminder already made of sections is left as
// it is (edits made since aren't overwritten), and a person's money reminder
// is only created when they don't have one by that name.

const API = process.env.HOME_HUB_API ?? "https://home.cristinegennaro.com/api/v1/tools";
const APPLY = process.argv.includes("--apply");

const MORNING_ID = "1cae5344-369c-4c59-873c-fccdd29fe726";
const WEEK_ID = "e49b45f8-e600-4db0-8fce-afc9fb00635b";
const ADULTS = [
  { id: "2719c45f-e59b-4243-a9de-1b98b90481eb", name: "Gennaro" },
  { id: "9a124adb-6107-41f5-8638-8ba9afa4de13", name: "Cristine" },
];
const MONEY_NAME = "Your money heads-up";

async function call<T = any>(name: string, input: Record<string, unknown>): Promise<T> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await fetch(`${API}/${name}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  const body = await res.json();
  if (!res.ok || body.error) throw new Error(`${name}: ${body.error ?? res.status} ${JSON.stringify(body.details ?? "")}`);
  return body.result as T;
}

const MORNING_PROMPT = `Write the household's morning message for the family WhatsApp group.

Start with "*Good morning!*" and today's weekday and date (e.g. "*Good morning!* Sunday, December 6"). Then the sections below, in order, each under its *bold* title; leave out any section with nothing in it. Mark overdue tasks with ⚠️. Concise, no filler, nothing that isn't in the data, plain text with WhatsApp formatting, under 300 words.

If there's nothing at all today or in the next few days, write just: "*Good morning!* <date>" and "All clear today — nothing big coming up in the next few days. 🌤️"

For the PUSH line (≤140 characters, " · " between items): the number of overdue tasks first if any ("⚠️ 1 overdue"), then the pregnancy week if there is one ("7w4d"), then "N tasks · M events" today, one upcoming highlight (a trip or notable event in the next 3 days), any home alert ("🏠 Front door unlocked"), and "⚠️ Money" when the Money section has a ⚠️ or 🔴 line. Only the ⚠️ and 🏠 emoji there.`;

const MORNING_BLOCKS = [
  {
    id: "baby",
    title: "Baby",
    tool: "get_pregnancy_status",
    instructions:
      'First section, right after the greeting. First line "🤰 <gestationalAge> · <daysToGo> days to go"; when newWeek is true make it "🎉 Week <weeks> starts today · <daysToGo> days to go". Then one "• " line per care item: OVERDUE → "⚠️ <title> — window closed <windowEnd>", DUE_NOW → "<title> — due by <windowEnd>", SOON → "<title> — window opens <windowStart>". Dates like "Oct 29". No baby-development facts or advice. Leave out when there is no active pregnancy.',
  },
  {
    id: "tasks",
    title: "Today",
    tool: "list_tasks",
    instructions: "Tasks due today or overdue only (overdue first, with ⚠️ and how many days late), with who they're for.",
  },
  {
    id: "events",
    title: "Today",
    tool: "list_calendar_events",
    input: { startDate: "{{today}}", endDate: "{{today+1}}" },
    instructions: "Today's events with their time (all-day ones first) and who they're for.",
  },
  {
    id: "where",
    title: "Today",
    tool: "list_calendar_days",
    input: { fromDate: "{{today}}", toDate: "{{today}}" },
    instructions: "Who's where today (office, home, PTO, daycare…), compactly, only what's set.",
  },
  {
    id: "trips",
    title: "Coming up",
    tool: "list_trips",
    instructions: "Trips starting or going on in the next 3 days, with how many days away.",
  },
  {
    id: "soon",
    title: "Coming up",
    tool: "list_calendar_events",
    input: { startDate: "{{today+1}}", endDate: "{{today+4}}" },
    instructions: "The next 3 days: all-day events, and events for two or more people or the whole household (not one person's own), with the day.",
  },
  {
    id: "home",
    title: "Home",
    tool: "get_home_devices",
    instructions:
      'Only what\'s notable: unlocked doors, an open garage, a running washer or dryer, low batteries, and the indoor temperature. Keep it to a line or two, e.g. "🏠 Inside 68°F heat, all else normal". Leave the section out if nothing is notable.',
  },
  {
    id: "weather",
    title: "Weather",
    tool: "get_weather_briefing",
    instructions:
      'Plain mode: one line with temperature, wind if notable, conditions and flight rules, e.g. "☀️ 82°F, winds 160@12, VFR", from the parsed METAR (not the raw string), plus a short TAF summary if it has meaningful periods ("clear through afternoon, TSRA after 6pm"). Aviation mode (someone flies soon): the raw METAR and TAF, a decoded summary of significant weather, a one-line VFR/MVFR/IFR verdict, and why ("For your flight on 4/12…"); under ~150 words. Leave out when not available.',
  },
  {
    id: "reminders",
    title: "Reminders",
    tool: "list_reminders",
    input: { firesOn: "today" },
    instructions:
      'One line per reminder firing today, earliest first, leaving out this morning summary: 👥 for the household or 👤 + the person, the time, the name and its message, e.g. "💊 8am — Daily supplements: Vitamin B12, Omega-3". Past 4, the 4 earliest and "…and N more".',
  },
  { id: "money", title: "Money", tool: "get_money_brief", input: { ledger: "household" }, verbatim: true, instructions: "Last section." },
];

const WEEK_PROMPT = `Write the Sunday week-review message for the family WhatsApp group, about the week in the week plan.

If the plan's review says the week is already reviewed (review.reviewedAt is set), answer SKIP.

First line: "🗓️ *Week review* · <Mon, Nov 16 – Sun, Nov 22>" (weekStart to weekEnd). Then how many events are on the calendar ("12 events on the calendar." or "Nothing on the calendar yet."). Then the sections below, each after a blank line. Last line: "10 minutes to plan it: https://home.cristinegennaro.com/week?week=<weekStart>".

Plain text, WhatsApp formatting, one line per item, no filler, nothing that isn't in the data. For the PUSH line: the week's range and how many things need a decision.`;

const WEEK_BLOCKS = [
  {
    id: "glance",
    title: "The week at a glance",
    tool: "get_week_plan",
    instructions:
      'No title for this section, just the lines: "💵 <person> paid <Day> (~$<usual net>)" per payday; "🧾 N scheduled payments: $X out, $Y in"; "✈️ <trip> starts <Day>" for trips starting; "🎂 <name>\'s birthday <Day> (<age>)"; "🩺 <person>: <visit> <Day>"; "✅ N tasks due this week" (not overdue ones); "🐾 <pet>: daycare Wed, boarding Fri" for pet days other than with us.',
  },
  {
    id: "decide",
    title: "Needs a decision",
    instructions:
      'Under "*Needs a decision*", from the week plan\'s attention list: "👤 N family-calendar events with nobody assigned"; "🏢 Office/home not set: <person> (N days)"; "🍼 Care not set: <person> (N days)"; "🍼 <detail>" for care gaps; "⏰ <detail>" overdue tasks; "🩺 <detail>" care items; "🧳 <detail>" trip prep. Leave out if nothing needs a decision.',
  },
];

const MONEY_PROMPT = `A private heads-up about the person's own money.

If the Money section has no ⚠️, 🔴 or 🟠 line (nothing needs attention), answer SKIP. Otherwise send only the Money section's lines, with no greeting and no title. For the PUSH line: the most urgent item, shortened.`;

const MONEY_BLOCKS = [{ id: "money", title: "Money", tool: "get_money_brief", input: { ledger: "me" }, verbatim: true }];

// The trip / flight / hotel built-ins became read ops; each reminder is one
// exact section fed by the one it fires for, sent as is (no prompt, so no Janet).
const BUILT_IN_BLOCKS: Record<string, Array<Record<string, unknown>>> = {
  TRIP_CHECKLIST: [{ id: "checklist", title: "Checklist", tool: "get_trip_checklist_status", input: { tripId: "{{tripId}}", lead: "{{lead}}" }, verbatim: true }],
  FLIGHT: [{ id: "flight", title: "Flight", tool: "get_flight_brief", input: { legId: "{{legId}}" }, verbatim: true }],
  HOTEL: [{ id: "hotel", title: "Hotel", tool: "get_hotel_brief", input: { reservationId: "{{reservationId}}" }, verbatim: true }],
};

async function main() {
  const { reminders } = await call<{ reminders: Array<{ id: string; name: string; personId: string | null; contentKind: string | null; blocks: unknown[]; link?: string | null }> }>("list_reminders", { status: "ALL" });
  const plan: Array<{ what: string; input: Record<string, unknown> }> = [];

  for (const [id, blocks, prompt] of [
    [MORNING_ID, MORNING_BLOCKS, MORNING_PROMPT],
    [WEEK_ID, WEEK_BLOCKS, WEEK_PROMPT],
  ] as const) {
    const r = reminders.find((x) => x.id === id);
    if (!r) throw new Error(`No reminder ${id}`);
    if (r.blocks.length) {
      console.log(`skip "${r.name}": already made of sections`);
      continue;
    }
    plan.push({ what: `update "${r.name}" (${r.contentKind ?? "no built-in"} → ${blocks.length} sections + prompt)`, input: { reminderId: id, contentKind: null, blocks, prompt } });
  }
  for (const r of reminders) {
    const blocks = r.contentKind ? BUILT_IN_BLOCKS[r.contentKind] : undefined;
    if (!blocks || r.blocks.length) continue;
    plan.push({ what: `update "${r.name}" (${r.contentKind} → exact section from ${blocks[0].tool})`, input: { reminderId: r.id, contentKind: null, blocks } });
  }
  // Where tapping each one's phone notification goes (only where none is set;
  // the trip ones open their trip without one).
  for (const r of reminders) {
    const link = r.link ? null : r.id === MORNING_ID ? "/" : r.id === WEEK_ID ? "/week" : r.name === MONEY_NAME ? "/finance" : r.name === "Finance: the week ahead" ? "/finance/scheduled" : null;
    if (link) plan.push({ what: `"${r.name}"${r.personId ? ` (${ADULTS.find((a) => a.id === r.personId)?.name ?? r.personId})` : ""} opens ${link} when tapped`, input: { reminderId: r.id, link } });
  }
  for (const p of ADULTS) {
    const had = reminders.find((x) => x.personId === p.id && x.name === MONEY_NAME);
    if (had) {
      console.log(`skip ${p.name}'s "${MONEY_NAME}": already there`);
      continue;
    }
    plan.push({
      what: `create ${p.name}'s "${MONEY_NAME}" (daily 6:00, phone notification, skipped unless something needs attention)`,
      input: {
        name: MONEY_NAME,
        rrule: "RRULE:FREQ=DAILY;BYHOUR=6;BYMINUTE=0",
        channels: ["PUSH"],
        kind: "finance",
        personId: p.id,
        blocks: MONEY_BLOCKS,
        prompt: MONEY_PROMPT,
      },
    });
  }

  for (const step of plan) {
    console.log(`${APPLY ? "→" : "would"} ${step.what}`);
    if (!APPLY) continue;
    const out = await call<{ reminder: { id: string; when: string; next: string | null } }>("save_reminder", step.input);
    console.log(`   saved ${out.reminder.id}: ${out.reminder.when}, next ${out.reminder.next}`);
  }
  if (!APPLY) console.log("\nDry run. Pass --apply to save.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
