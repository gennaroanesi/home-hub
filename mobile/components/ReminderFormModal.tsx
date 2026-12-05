// Create / edit one reminder on the phone (lib/reminders.ts): the twin of
// the web's components/reminder-modal.tsx. When: once at a date and time,
// repeating (every day, several times a day, weekly, monthly or a custom
// RRULE, with optional from / until dates), or before each trip / flight /
// hotel check-in by an offset. What: a message, a built-in (CONTENT_KINDS,
// the trip / flight / hotel ones only before that event) and/or a prompt
// Janet answers at send time. To: the household or one person, on the
// channels picked (none = each person's defaults). An existing one can also
// be paused / resumed and deleted here.
//
// Every write goes through the ops (save_reminder, set_reminder_status,
// delete_reminder) via callOp, so the rules and the next fire time are the
// same as the web's, Janet's and the API's. The repeat rules are built by
// lib/reminder-schedule.ts (scheduleModeOf / buildScheduleRrule), shared
// with the web SchedulePicker. Opened from the reminders screen
// (app/(tabs)/more/reminders.tsx) and from RemindersSection, which passes
// `initialValues` (lib/reminder-defaults.ts) with the parent link.

import { useEffect, useRef, useState } from "react";
import { Alert, Platform, Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import DateTimePicker from "@react-native-community/datetimepicker";

import { callOp, type OpCallResult } from "../lib/ops";
import { useAllPeople } from "../lib/use-people";
import { PeoplePicker } from "./PeoplePicker";
import { ACCENT, Chip, fs } from "./finance/ui";
import { DateField, Field, FormSheet, Input, ff } from "./finance/form";
import {
  CHANNEL_LABELS,
  CONTENT_KINDS,
  CONTENT_LABELS,
  CONTENT_NEEDS,
  RELATIVE_LABELS,
  RELATIVE_TO,
  REMINDER_CHANNELS,
  type ContentKind,
  type RelativeTo,
  type ReminderChannel,
} from "../../lib/reminders";
import { buildScheduleRrule, scheduleModeOf, schedulePartsOf, type ScheduleMode } from "../../lib/reminder-schedule";
import type { ReminderModalInitialValues, ReminderParentType } from "../../lib/reminder-defaults";
import type { ReminderBlock } from "../../lib/reminder-blocks";
import { ReminderBlocksFields } from "./ReminderBlocksFields";
import { testAudiences } from "../../lib/reminder-delivery";
import { householdMembers } from "../../lib/household";

/** A reminder as list_reminders returns it (what the phone lists and edits). */
export type PhoneReminder = Extract<OpCallResult<"list_reminders">, { result: unknown }>["result"]["reminders"][number];

type Timing = "TIME" | "RELATIVE";

const UNITS = [
  { minutes: 1, label: "minutes" },
  { minutes: 60, label: "hours" },
  { minutes: 1440, label: "days" },
];

const MODES: { id: ScheduleMode; label: string }[] = [
  { id: "once", label: "Once" },
  { id: "daily", label: "Every day" },
  { id: "multiple", label: "Several times a day" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
  { id: "custom", label: "Custom" },
];

const WEEKDAYS: { key: string; label: string }[] = [
  { key: "MO", label: "Mon" },
  { key: "TU", label: "Tue" },
  { key: "WE", label: "Wed" },
  { key: "TH", label: "Thu" },
  { key: "FR", label: "Fri" },
  { key: "SA", label: "Sat" },
  { key: "SU", label: "Sun" },
];

const pad = (n: number) => String(n).padStart(2, "0");

/** An ISO instant (or a local "YYYY-MM-DDTHH:mm") as the phone's local date + time. */
function localParts(iso: string | null | undefined): { date: string; time: string } {
  if (!iso) return { date: "", time: "09:00" };
  if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso)) return { date: iso.slice(0, 10), time: iso.slice(11, 16) || "09:00" };
  const d = new Date(iso);
  if (isNaN(d.getTime())) return { date: "", time: "09:00" };
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

/** An existing one-time reminder whose time wasn't changed (to the minute). */
function sameOnce(r: PhoneReminder | null, at: string | null): boolean {
  if (!r || !at || r.rrule || r.relativeTo || !r.scheduledAt) return false;
  return Math.floor(new Date(r.scheduledAt).getTime() / 60_000) === Math.floor(new Date(at).getTime() / 60_000);
}

function splitOffset(minutes: number | null | undefined): { amount: string; unit: number } {
  const m = minutes ?? 0;
  if (m && m % 1440 === 0) return { amount: String(m / 1440), unit: 1440 };
  if (m && m % 60 === 0) return { amount: String(m / 60), unit: 60 };
  return { amount: String(m), unit: 1 };
}

function timeLabel(t: string): string {
  const [h, m] = t.split(":").map((x) => parseInt(x, 10));
  const d = new Date();
  d.setHours(h || 0, m || 0, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** "HH:MM" with the native time picker. */
function TimeField({ value, onChange, onRemove }: { value: string; onChange: (v: string) => void; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  const [h, m] = value.split(":").map((x) => parseInt(x, 10));
  const seed = new Date();
  seed.setHours(h || 0, m || 0, 0, 0);
  return (
    <>
      <Pressable onPress={() => setOpen((v) => !v)} style={ff.dateBtn}>
        <Text style={ff.dateText}>{timeLabel(value)}</Text>
        {onRemove ? (
          <Pressable onPress={onRemove} hitSlop={8}>
            <Ionicons name="close-circle" size={18} color="#bbb" />
          </Pressable>
        ) : (
          <Ionicons name="time-outline" size={16} color="#999" />
        )}
      </Pressable>
      {open && (
        <View style={ff.spinnerCard}>
          <DateTimePicker
            value={seed}
            mode="time"
            display={Platform.OS === "ios" ? "spinner" : "default"}
            themeVariant="light"
            onChange={(_, picked) => {
              if (Platform.OS !== "ios") setOpen(false);
              if (picked) onChange(`${pad(picked.getHours())}:${pad(picked.getMinutes())}`);
            }}
          />
        </View>
      )}
    </>
  );
}

/** Sections as sent: empty ones dropped, a section with only a tool titled by it. */
const cleanBlocks = (blocks: ReminderBlock[]) =>
  blocks.filter((b) => b.title.trim() || b.tool?.trim()).map((b) => ({ ...b, title: b.title.trim() || b.tool!.trim(), tool: b.tool?.trim() || null }));

export function ReminderFormModal({
  visible,
  reminder,
  initialValues,
  onClose,
  onSaved,
}: {
  visible: boolean;
  /** The reminder to edit; null = a new one. */
  reminder: PhoneReminder | null;
  /** A new reminder's starting values (ignored when editing), e.g. from RemindersSection. */
  initialValues?: ReminderModalInitialValues;
  onClose: () => void;
  /** After a save, pause / resume or delete: the caller reloads its list. */
  onSaved: (reminderId: string | null) => void;
}) {
  const { people } = useAllPeople();
  const [name, setName] = useState("");
  const [timing, setTiming] = useState<Timing>("TIME");
  const [mode, setMode] = useState<ScheduleMode>("once");
  const [onceDate, setOnceDate] = useState("");
  const [onceTime, setOnceTime] = useState("09:00");
  const [times, setTimes] = useState<string[]>(["08:00"]);
  const [days, setDays] = useState<string[]>(["MO"]);
  const [monthDay, setMonthDay] = useState("1");
  const [custom, setCustom] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [relativeTo, setRelativeTo] = useState<RelativeTo>("TRIP");
  const [offsetAmount, setOffsetAmount] = useState("1");
  const [offsetUnit, setOffsetUnit] = useState(1440);
  const [message, setMessage] = useState("");
  const [contentKind, setContentKind] = useState<ContentKind | "">("");
  const [prompt, setPrompt] = useState("");
  const [blocks, setBlocks] = useState<ReminderBlock[]>([]);
  const [personId, setPersonId] = useState("");
  const [toPerson, setToPerson] = useState(false);
  const [channels, setChannels] = useState<ReminderChannel[]>([]);
  const [kind, setKind] = useState("");
  const [parentType, setParentType] = useState<ReminderParentType | null>(null);
  const [parentId, setParentId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Read when the sheet opens, not on every change: callers build it inline.
  const initialRef = useRef(initialValues);
  initialRef.current = initialValues;

  useEffect(() => {
    if (!visible) return;
    const r = reminder;
    const iv = r ? undefined : initialRef.current;
    setName(r?.name ?? iv?.name ?? "");
    setTiming(r?.relativeTo ? "RELATIVE" : "TIME");
    const rule = r?.rrule ?? null;
    setMode(rule ? scheduleModeOf({ rrule: rule }) : "once");
    const parts = schedulePartsOf(rule);
    // "Several times a day" starts with two times when it's picked fresh.
    setTimes(rule ? parts.times : ["08:00"]);
    setDays(parts.days);
    setMonthDay(String(parts.monthDay));
    setCustom(rule ?? "");
    const once = localParts(r ? (r.rrule || r.relativeTo ? null : r.scheduledAt) : iv?.firesAt);
    setOnceDate(once.date);
    setOnceTime(once.time);
    setStartDate(r?.startDate ?? "");
    setEndDate(r?.endDate ?? "");
    setRelativeTo((r?.relativeTo as RelativeTo) ?? "TRIP");
    const off = splitOffset(r?.offsetMinutes ?? 1440);
    setOffsetAmount(off.amount);
    setOffsetUnit(off.unit);
    setMessage(r?.message ?? iv?.message ?? "");
    setContentKind((r?.contentKind as ContentKind) ?? "");
    setPrompt(r?.prompt ?? "");
    setBlocks((r?.blocks ?? []) as ReminderBlock[]);
    const pid = r ? r.personId ?? "" : iv?.targetKind === "PERSON" ? iv.personId ?? "" : "";
    setPersonId(pid);
    setToPerson(!!pid);
    setChannels((r?.channels ?? []).filter((c): c is ReminderChannel => (REMINDER_CHANNELS as readonly string[]).includes(c)));
    setKind(r?.kind ?? iv?.kind ?? "");
    setParentType((r?.parentType as ReminderParentType) ?? iv?.parentType ?? null);
    setParentId(r?.parentId ?? iv?.parentId ?? null);
  }, [visible, reminder]);

  // Built-ins that fit the timing picked: trip / flight / hotel ones only before that event.
  const builtIns = CONTENT_KINDS.filter((k) => {
    const needs = CONTENT_NEEDS[k];
    return timing === "RELATIVE" ? !needs || needs === relativeTo : !needs;
  });

  function pickMode(next: ScheduleMode) {
    if (next === "multiple" && mode !== "multiple" && times.length < 2) setTimes(["09:00", "21:00"]);
    if (next !== "multiple" && times.length > 1) setTimes([times[0]]);
    setMode(next);
  }

  async function save() {
    if (!name.trim()) return Alert.alert("Give it a name");
    if (toPerson && !personId) return Alert.alert("Pick a person");
    const timed = timing === "TIME";
    let at: string | null = null;
    let rrule: string | null = null;
    if (timed) {
      if (mode === "once") {
        if (!onceDate) return Alert.alert("Pick when it fires");
        const d = new Date(`${onceDate}T${onceTime || "09:00"}:00`);
        if (isNaN(d.getTime())) return Alert.alert("Pick when it fires");
        at = d.toISOString();
      } else if (mode === "custom") {
        rrule = custom.trim() || null;
        if (!rrule) return Alert.alert("Type the repeat rule", "e.g. RRULE:FREQ=DAILY;BYHOUR=8;BYMINUTE=0");
      } else {
        const day = Math.min(31, Math.max(1, parseInt(monthDay, 10) || 1));
        rrule = buildScheduleRrule(mode, { times, days, monthDay: day });
        if (!rrule) return Alert.alert(mode === "weekly" ? "Pick at least one day" : "Add a time");
      }
    }
    const minutes = Math.round(Number(offsetAmount || 0) * offsetUnit);
    setBusy(true);
    const res = await callOp("save_reminder", {
      ...(reminder ? { reminderId: reminder.id } : {}),
      name: name.trim(),
      kind: kind.trim() || null,
      message: message.trim() || null,
      contentKind: contentKind && builtIns.includes(contentKind) ? contentKind : null,
      prompt: prompt.trim() || null,
      blocks: cleanBlocks(blocks),
      ...(timed
        ? rrule
          ? { rrule, startDate: startDate || null, endDate: endDate || null }
          : sameOnce(reminder, at)
            ? {} // unchanged: re-sending `at` would re-arm one that already went out
            : { at, startDate: null, endDate: null }
        : { relativeTo, offsetMinutes: minutes, startDate: null, endDate: null }),
      personId: toPerson ? personId : null,
      channels,
      parentType,
      parentId,
    });
    setBusy(false);
    if ("error" in res) return Alert.alert("Couldn't save the reminder", res.error);
    onSaved(res.result.reminder.id);
    onClose();
  }

  // "Send a test": once now, as written here (unsaved changes included), to the picked audience.
  const audiences = testAudiences(householdMembers(people).map((p) => ({ id: p.id, name: p.name, email: p.email })));
  const [testTo, setTestTo] = useState<string>("group:WHATSAPP");
  const [testing, setTesting] = useState(false);
  async function sendTest() {
    const a = audiences.find((x) => x.key === testTo);
    if (!reminder || !a) return;
    setTesting(true);
    const res = await callOp("send_test_reminder", {
      reminderId: reminder.id,
      to: a.to,
      channels: a.channels,
      prompt: prompt.trim() || null,
      message: message.trim() || null,
      blocks: cleanBlocks(blocks),
    });
    setTesting(false);
    if ("error" in res) return Alert.alert("Couldn't send the test", res.error);
    Alert.alert("Test on its way", `${a.label}. ${res.result.note}`);
  }

  async function toggleStatus() {
    if (!reminder) return;
    setBusy(true);
    const res = await callOp("set_reminder_status", { reminderId: reminder.id, status: reminder.status === "PAUSED" ? "PENDING" : "PAUSED" });
    setBusy(false);
    if ("error" in res) return Alert.alert("Update failed", res.error);
    onSaved(reminder.id);
    onClose();
  }

  function confirmDelete() {
    if (!reminder) return;
    Alert.alert("Delete reminder?", `"${reminder.name}" will be removed.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          setBusy(true);
          const res = await callOp("delete_reminder", { reminderId: reminder.id });
          setBusy(false);
          if ("error" in res) return Alert.alert("Delete failed", res.error);
          onSaved(null);
          onClose();
        },
      },
    ]);
  }

  const toggleChannel = (c: ReminderChannel) => setChannels(channels.includes(c) ? channels.filter((x) => x !== c) : [...channels, c]);
  const toggleDay = (d: string) => setDays(days.includes(d) ? days.filter((x) => x !== d) : WEEKDAYS.map((w) => w.key).filter((k) => k === d || days.includes(k)));
  const active = reminder && (reminder.status === "PENDING" || reminder.status === "PAUSED");

  return (
    <FormSheet visible={visible} title={reminder ? "Edit reminder" : "New reminder"} onClose={onClose} onSave={() => void save()} busy={busy} canSave={!!name.trim()}>
      <Field label="Name">
        <Input value={name} onChangeText={setName} placeholder="Ibuprofen, Flight check-in, Week ahead…" autoFocus={!reminder && !initialRef.current?.name} />
      </Field>

      {reminder?.legacyItems && <Text style={fs.muted}>An old-style reminder with items: it no longer fires. Give it a message (or a built-in) and save to bring it back.</Text>}

      <Field label="When">
        <View style={fs.chipRow}>
          <Chip label="At a time, or repeating" on={timing === "TIME"} onPress={() => setTiming("TIME")} />
          <Chip label="Before each trip / flight / hotel" on={timing === "RELATIVE"} onPress={() => setTiming("RELATIVE")} />
        </View>
      </Field>

      {timing === "TIME" ? (
        <>
          <View style={fs.chipRow}>
            {MODES.map((m) => (
              <Chip key={m.id} label={m.label} on={mode === m.id} onPress={() => pickMode(m.id)} />
            ))}
          </View>
          {mode === "once" && (
            <>
              <DateField value={onceDate} onChange={setOnceDate} placeholder="Pick a date" />
              <TimeField value={onceTime} onChange={setOnceTime} />
            </>
          )}
          {(mode === "daily" || mode === "weekly" || mode === "monthly") && (
            <Field label="Time">
              <TimeField value={times[0] ?? "08:00"} onChange={(t) => setTimes([t])} />
            </Field>
          )}
          {mode === "multiple" && (
            <Field label="Times of day">
              {times.map((t, i) => (
                <TimeField
                  key={i}
                  value={t}
                  onChange={(v) => setTimes(times.map((x, j) => (j === i ? v : x)))}
                  onRemove={times.length > 1 ? () => setTimes(times.filter((_, j) => j !== i)) : undefined}
                />
              ))}
              <Pressable onPress={() => setTimes([...times, "12:00"])} style={ff.smallBtn}>
                <Ionicons name="add" size={14} color="#735f55" />
                <Text style={ff.smallBtnText}>Add time</Text>
              </Pressable>
            </Field>
          )}
          {mode === "weekly" && (
            <Field label="Days">
              <View style={fs.chipRow}>
                {WEEKDAYS.map((d) => (
                  <Chip key={d.key} label={d.label} on={days.includes(d.key)} onPress={() => toggleDay(d.key)} />
                ))}
              </View>
            </Field>
          )}
          {mode === "monthly" && (
            <Field label="Day of the month">
              <Input value={monthDay} onChangeText={(v) => setMonthDay(v.replace(/[^0-9]/g, "").slice(0, 2))} keyboardType="number-pad" placeholder="1" />
            </Field>
          )}
          {mode === "custom" && (
            <Field label="Repeat rule" hint="Advanced: an RRULE in local time">
              <Input value={custom} onChangeText={setCustom} placeholder="RRULE:FREQ=DAILY;BYHOUR=8;BYMINUTE=0" autoCapitalize="characters" autoCorrect={false} />
            </Field>
          )}
          {mode !== "once" && (
            <>
              <Field label="From (optional)">
                <DateField value={startDate} onChange={setStartDate} placeholder="Starting now" clearable />
              </Field>
              <Field label="Until (optional)" hint="The last day it fires, e.g. the end of a course">
                <DateField value={endDate} onChange={setEndDate} placeholder="No end" clearable />
              </Field>
            </>
          )}
        </>
      ) : (
        <Field label="How long before" hint="Covers every upcoming one, and goes to that trip's people.">
          <Input value={offsetAmount} onChangeText={(v) => setOffsetAmount(v.replace(/[^0-9.]/g, ""))} keyboardType="decimal-pad" placeholder="1" />
          <View style={fs.chipRow}>
            {UNITS.map((u) => (
              <Chip key={u.minutes} label={u.label} on={offsetUnit === u.minutes} onPress={() => setOffsetUnit(u.minutes)} />
            ))}
          </View>
          <Text style={fs.muted}>before</Text>
          <View style={fs.chipRow}>
            {RELATIVE_TO.map((k) => (
              <Chip key={k} label={RELATIVE_LABELS[k]} on={relativeTo === k} onPress={() => setRelativeTo(k)} />
            ))}
          </View>
        </Field>
      )}

      <Field label="Message">
        <Input value={message} onChangeText={setMessage} placeholder="Ibuprofen 600mg, with food" multiline />
      </Field>
      {builtIns.length > 0 && (
        <Field label="Built-in content (optional)">
          <View style={fs.chipRow}>
            <Chip label="None" on={!contentKind || !builtIns.includes(contentKind)} onPress={() => setContentKind("")} />
            {builtIns.map((k) => (
              <Chip key={k} label={CONTENT_LABELS[k]} on={contentKind === k} onPress={() => setContentKind(k)} />
            ))}
          </View>
        </Field>
      )}
      <ReminderBlocksFields value={blocks} onChange={setBlocks} />
      <Field
        label={blocks.length ? "Instructions for Janet" : "Ask Janet (optional)"}
        hint={
          blocks.length
            ? "The whole message: tone, order, length, and when to send nothing (SKIP). She only reads; she can't change anything."
            : "Janet answers this when it fires, looking up live data. She only reads; she can't change anything."
        }
      >
        <Input
          value={prompt}
          onChangeText={setPrompt}
          placeholder={
            blocks.length
              ? "Warm greeting with the date, then the sections in order with *bold* titles. Under 300 words. If nothing needs attention, answer SKIP."
              : "What's coming next week in finance: payments, paychecks, balance moves needed, card due dates?"
          }
          multiline
        />
      </Field>

      <Field label="To">
        <View style={fs.chipRow}>
          <Chip label="Household" on={!toPerson} onPress={() => setToPerson(false)} />
          <Chip label="A person" on={toPerson} onPress={() => setToPerson(true)} />
        </View>
        {toPerson && (
          <PeoplePicker single required title="Person" people={people} selectedIds={personId ? [personId] : []} onChange={(ids) => setPersonId(ids[0] ?? "")} placeholder="Pick someone" />
        )}
      </Field>
      <Field label="Channels" hint={channels.length ? undefined : "None picked: each person's defaults (WhatsApp and phone notifications, never email)."}>
        <View style={fs.chipRow}>
          {REMINDER_CHANNELS.map((c) => (
            <Chip key={c} label={CHANNEL_LABELS[c]} on={channels.includes(c)} onPress={() => toggleChannel(c)} />
          ))}
        </View>
      </Field>
      <Field label="Tag (optional)">
        <Input value={kind} onChangeText={setKind} placeholder="medication, chore…" autoCapitalize="none" />
      </Field>

      {reminder && (
        <Field label="Send a test" hint="Janet writes it now, as she would when it fires, and sends it once, marked as a test. Unsaved changes are used; nothing is saved.">
          <View style={fs.chipRow}>
            {audiences.map((a) => (
              <Chip key={a.key} label={a.label} on={testTo === a.key} onPress={() => setTestTo(a.key)} />
            ))}
          </View>
          <Pressable onPress={() => void sendTest()} disabled={testing} style={[ff.smallBtn, { marginTop: 8, opacity: testing ? 0.5 : 1 }]}>
            <Ionicons name="flask-outline" size={14} color={ACCENT} />
            <Text style={ff.smallBtnText}>{testing ? "Sending…" : "Send test"}</Text>
          </Pressable>
        </Field>
      )}

      {reminder && (
        <View style={{ gap: 4, marginTop: 8 }}>
          {active && (
            <Pressable onPress={() => void toggleStatus()} disabled={busy} style={ff.dangerBtn}>
              <Text style={[ff.dangerText, { color: "#735f55" }]}>{reminder.status === "PAUSED" ? "Resume reminder" : "Pause reminder"}</Text>
            </Pressable>
          )}
          <Pressable onPress={confirmDelete} disabled={busy} style={ff.dangerBtn}>
            <Text style={ff.dangerText}>Delete reminder</Text>
          </Pressable>
        </View>
      )}
    </FormSheet>
  );
}
