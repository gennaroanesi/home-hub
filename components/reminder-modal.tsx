"use client";

// Create / edit one reminder (lib/reminders.ts): when, what it sends, who
// to, on which channels. Saves through the save_reminder op, so the rules
// (and the next time it fires) are the same as Janet's and the API's.
// Opened from /reminders and from a task, event or trip
// (components/reminders-section.tsx), which pre-fills `initialValues`.

import React, { useEffect, useState } from "react";
import { generateClient } from "aws-amplify/data";
import { Button } from "@heroui/button";
import { Input, Textarea } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import { Checkbox, CheckboxGroup } from "@heroui/checkbox";
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter } from "@heroui/modal";
import { addToast } from "@heroui/react";

import { SchedulePicker } from "@/components/schedule-picker";
import { PeoplePicker } from "@/components/people-picker";
import { parseItems } from "@/lib/reminder-schedule";
import {
  CHANNEL_LABELS,
  RELATIVE_LABELS,
  RELATIVE_TO,
  REMINDER_CHANNELS,
  LINK_PRESETS,
  type RelativeTo,
  type ReminderChannel,
} from "@/lib/reminders";
import { callOp } from "@/lib/ops-client";
import type { ReminderModalInitialValues, ReminderParentType } from "@/lib/reminder-defaults";
import type { Schema } from "@/amplify/data/resource";
import { EndDateInput, endsBeforeStart } from "@/components/clear-field-button";
import { ReminderBlocksEditor } from "@/components/reminder-blocks-editor";
import { ReminderTestButton } from "@/components/reminder-test-button";
import { parseBlocks, type ReminderBlock } from "@/lib/reminder-blocks";

const client = generateClient<Schema>({ authMode: "userPool" });

type Reminder = Schema["homeReminder"]["type"];
type Person = Schema["homePerson"]["type"];

// The initial-values shape lives in lib/reminder-defaults.ts, shared with the phone's ReminderFormModal.
export type { ReminderModalInitialValues, ReminderParentType } from "@/lib/reminder-defaults";

interface ReminderModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  people: Person[];
  /** Existing reminder when editing; null/undefined means create. */
  editing?: Reminder | null;
  /** Pre-filled values for create mode. Ignored when `editing` is set. */
  initialValues?: ReminderModalInitialValues;
  /** Fired after a successful create/update; parent refreshes its list. */
  onSaved?: (reminderId: string) => void;
}

type Timing = "TIME" | "RELATIVE";
const UNITS = [
  { key: "60", label: "hours" },
  { key: "1440", label: "days" },
  { key: "1", label: "minutes" },
];

/** An ISO instant as the browser's local "YYYY-MM-DDTHH:mm" (what SchedulePicker's once field shows). */
function toLocalInput(iso: string | null | undefined): string | null {
  if (!iso) return null;
  if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso)) return iso.slice(0, 16);
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Sections as sent: empty ones dropped, a section with only a tool titled by it. */
const cleanBlocks = (blocks: ReminderBlock[]) =>
  blocks.filter((b) => b.title.trim() || b.tool?.trim()).map((b) => ({ ...b, title: b.title.trim() || b.tool!.trim(), tool: b.tool?.trim() || null }));

function splitOffset(minutes: number | null | undefined): { amount: string; unit: string } {
  const m = minutes ?? 0;
  if (m && m % 1440 === 0) return { amount: String(m / 1440), unit: "1440" };
  if (m && m % 60 === 0) return { amount: String(m / 60), unit: "60" };
  return { amount: String(m), unit: "1" };
}

export function ReminderModal({ isOpen, onOpenChange, people, editing, initialValues, onSaved }: ReminderModalProps) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState("");
  const [timing, setTiming] = useState<Timing>("TIME");
  const [schedule, setSchedule] = useState<{ firesAt?: string | null; rrule?: string | null }>({});
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [relativeTo, setRelativeTo] = useState<RelativeTo>("TRIP");
  const [offsetAmount, setOffsetAmount] = useState("1");
  const [offsetUnit, setOffsetUnit] = useState("1440");
  const [message, setMessage] = useState("");
  const [prompt, setPrompt] = useState("");
  const [blocks, setBlocks] = useState<ReminderBlock[]>([]);
  const [targetKind, setTargetKind] = useState<"GROUP" | "PERSON">("GROUP");
  const [personId, setPersonId] = useState("");
  const [channels, setChannels] = useState<ReminderChannel[]>([]);
  const [link, setLink] = useState("");
  const [parentType, setParentType] = useState<ReminderParentType | null>(null);
  const [parentId, setParentId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const r = editing;
    // An old-style reminder with items: its items become the message.
    const legacy = r && !r.message && !r.contentKind && !r.prompt ? parseItems(r.items) : [];
    setName(r?.name ?? initialValues?.name ?? "");
    setKind(r?.kind ?? initialValues?.kind ?? "");
    setTiming(r?.relativeTo ? "RELATIVE" : "TIME");
    setSchedule(
      r
        ? r.rrule
          ? { rrule: r.rrule }
          : legacy[0]?.rrule
            ? { rrule: legacy[0].rrule }
            : { firesAt: toLocalInput(r.scheduledAt) }
        : { firesAt: toLocalInput(initialValues?.firesAt) },
    );
    setStartDate(r?.startDate ?? "");
    setEndDate(r?.endDate ?? legacy[0]?.endDate ?? "");
    setRelativeTo((r?.relativeTo as RelativeTo) ?? "TRIP");
    const off = splitOffset(r?.offsetMinutes ?? 1440);
    setOffsetAmount(off.amount);
    setOffsetUnit(off.unit);
    setMessage(r?.message ?? (legacy.length ? legacy.map((i) => [i.name, i.notes].filter(Boolean).join(", ")).join("\n") : initialValues?.message ?? ""));
    setPrompt(r?.prompt ?? "");
    setBlocks(parseBlocks(r?.blocks));
    setTargetKind(((r?.targetKind ?? initialValues?.targetKind) as "GROUP" | "PERSON") ?? "GROUP");
    setPersonId(r?.personId ?? initialValues?.personId ?? "");
    setChannels(((r?.channels ?? []) as string[]).filter((c): c is ReminderChannel => (REMINDER_CHANNELS as readonly string[]).includes(c)));
    setLink(r?.link ?? "");
    setParentType((r?.parentType as ReminderParentType) ?? initialValues?.parentType ?? null);
    setParentId(r?.parentId ?? initialValues?.parentId ?? null);
  }, [isOpen, editing, initialValues]);

  async function save(onClose: () => void) {
    if (targetKind === "PERSON" && !personId) {
      addToast({ title: "Pick a person", color: "warning" });
      return;
    }
    if (endsBeforeStart(startDate, endDate)) {
      addToast({ title: "The end date is before the start", color: "warning" });
      return;
    }
    const minutes = Math.round(Number(offsetAmount || 0) * Number(offsetUnit));
    const timed = timing === "TIME";
    const at = timed && !schedule.rrule && schedule.firesAt ? new Date(schedule.firesAt).toISOString() : null;
    if (timed && !schedule.rrule && !at) {
      addToast({ title: "Pick when it fires", color: "warning" });
      return;
    }
    setSaving(true);
    const res = await callOp(client, "save_reminder", {
      ...(editing ? { reminderId: editing.id } : {}),
      name: name.trim(),
      kind: kind.trim() || null,
      message: message.trim() || null,
      contentKind: null, // retired built-ins: saving clears an old one
      prompt: prompt.trim() || null,
      blocks: cleanBlocks(blocks),
      ...(timed
        ? schedule.rrule
          ? { rrule: schedule.rrule, startDate: startDate || null, endDate: endDate || null }
          : { at, startDate: null, endDate: null }
        : { relativeTo, offsetMinutes: minutes, startDate: null, endDate: null }),
      personId: targetKind === "PERSON" ? personId : null,
      channels,
      link: link.trim() || null,
      parentType,
      parentId,
    });
    setSaving(false);
    if ("error" in res) {
      addToast({ title: "Couldn't save the reminder", description: res.error, color: "danger" });
      return;
    }
    addToast({ title: editing ? "Reminder updated" : "Reminder created", description: res.result.reminder.when, color: "success" });
    onClose();
    onSaved?.(res.result.reminder.id);
  }

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="2xl" scrollBehavior="inside">
      <ModalContent>
        {(onClose) => (
          <>
            <ModalHeader>{editing ? "Edit reminder" : "New reminder"}</ModalHeader>
            <ModalBody className="gap-4">
              <Input label="Name" placeholder="Ibuprofen, Flight check-in, Week ahead…" value={name} onValueChange={setName} isRequired />

              <section className="space-y-2">
                <p className="text-sm font-medium">When</p>
                <Select
                  aria-label="Timing"
                  selectedKeys={[timing]}
                  onChange={(e) => e.target.value && setTiming(e.target.value as Timing)}
                  size="sm"
                >
                  <SelectItem key="TIME">At a time, or repeating</SelectItem>
                  <SelectItem key="RELATIVE">Before each trip / flight / hotel</SelectItem>
                </Select>
                {timing === "TIME" ? (
                  <>
                    <SchedulePicker value={schedule} onChange={(next) => setSchedule({ firesAt: next.firesAt ?? null, rrule: next.rrule ?? null })} />
                    {schedule.rrule && (
                      <div className="flex gap-2">
                        <Input size="sm" type="date" label="From (optional)" placeholder=" " value={startDate} onValueChange={setStartDate} />
                        <EndDateInput size="sm" label="Until (optional)" value={endDate} min={startDate || null} onChange={setEndDate} description="The last day it fires, e.g. the end of a course" />
                      </div>
                    )}
                  </>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Input size="sm" type="number" min={0} aria-label="How long before" value={offsetAmount} onValueChange={setOffsetAmount} className="w-20" />
                    <Select size="sm" aria-label="Unit" selectedKeys={[offsetUnit]} onChange={(e) => e.target.value && setOffsetUnit(e.target.value)} className="w-28">
                      {UNITS.map((u) => (
                        <SelectItem key={u.key}>{u.label}</SelectItem>
                      ))}
                    </Select>
                    <span className="text-sm text-default-500">before</span>
                    <Select size="sm" aria-label="Event" selectedKeys={[relativeTo]} onChange={(e) => e.target.value && setRelativeTo(e.target.value as RelativeTo)} className="w-52">
                      {RELATIVE_TO.map((k) => (
                        <SelectItem key={k}>{RELATIVE_LABELS[k]}</SelectItem>
                      ))}
                    </Select>
                    <p className="text-xs text-default-400 w-full">Covers every upcoming one, and goes to that trip&apos;s people.</p>
                  </div>
                )}
              </section>

              <section className="space-y-2">
                <p className="text-sm font-medium">What it sends</p>
                <Textarea size="sm" label="Message" placeholder="Ibuprofen 600mg, with food" minRows={1} value={message} onValueChange={setMessage} />
                <div>
                  <p className="text-sm">Sections</p>
                  <p className="text-xs text-default-400 mb-2">Each section loads its data when the reminder fires; Janet writes it up following the instructions below.</p>
                  <ReminderBlocksEditor value={blocks} onChange={setBlocks} />
                </div>
                <Textarea
                  size="sm"
                  label={blocks.length ? "Instructions for Janet" : "Ask Janet (optional)"}
                  placeholder={
                    blocks.length
                      ? "Warm greeting with the date, then the sections in order with *bold* titles. Under 300 words, plain text. If nothing needs attention, answer SKIP."
                      : "What's coming next week in finance: payments, paychecks, balance moves needed, card due dates?"
                  }
                  description={
                    blocks.length
                      ? "The whole message: tone, order, length, and when to send nothing (SKIP). She only reads; she can't change anything."
                      : "Janet answers this when it fires, looking up live data. She only reads; she can't change anything."
                  }
                  minRows={blocks.length ? 4 : 2}
                  value={prompt}
                  onValueChange={setPrompt}
                />
              </section>

              <section className="space-y-2">
                <p className="text-sm font-medium">To</p>
                <div className="flex gap-2">
                  <Select size="sm" aria-label="To" selectedKeys={[targetKind]} onChange={(e) => e.target.value && setTargetKind(e.target.value as "GROUP" | "PERSON")} className="max-w-[160px]">
                    <SelectItem key="GROUP">Household</SelectItem>
                    <SelectItem key="PERSON">A person</SelectItem>
                  </Select>
                  {targetKind === "PERSON" && (
                    <PeoplePicker single label="Person" people={people} selectedIds={personId ? [personId] : []} onChange={(ids) => setPersonId(ids[0] ?? "")} className="flex-1" />
                  )}
                </div>
                <CheckboxGroup
                  size="sm"
                  orientation="horizontal"
                  label="Channels"
                  description={channels.length ? undefined : "None picked: each person's defaults (WhatsApp and phone notifications, never email)."}
                  value={channels}
                  onValueChange={(v) => setChannels(v as ReminderChannel[])}
                >
                  {REMINDER_CHANNELS.map((c) => (
                    <Checkbox key={c} value={c}>
                      {CHANNEL_LABELS[c]}
                    </Checkbox>
                  ))}
                </CheckboxGroup>
              </section>

              <section className="space-y-2">
                <Input
                  size="sm"
                  label="Tapping the notification opens"
                  placeholder={timing === "RELATIVE" ? "The trip (default)" : "Just the app (default)"}
                  description="A page of the app, like /week or /finance/budget; before a trip, /trips/{{tripId}} is that trip."
                  value={link}
                  onValueChange={setLink}
                  isClearable
                  onClear={() => setLink("")}
                />
                <div className="flex flex-wrap gap-1">
                  {LINK_PRESETS.map((p) => (
                    <button
                      key={p.path}
                      type="button"
                      onClick={() => setLink(p.path)}
                      className={`px-2 py-0.5 rounded-full text-xs ${link === p.path ? "bg-primary text-primary-foreground" : "bg-default-100 text-default-600"}`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </section>

              <Input size="sm" label="Tag (optional)" placeholder="medication, chore…" value={kind} onValueChange={setKind} />
            </ModalBody>
            <ModalFooter>
              {editing ? (
                <div className="mr-auto">
                  <ReminderTestButton
                    reminderId={editing.id}
                    people={people}
                    draft={() => ({ prompt: prompt.trim() || null, message: message.trim() || null, blocks: cleanBlocks(blocks), link: link.trim() || null })}
                  />
                </div>
              ) : null}
              <Button variant="light" onPress={onClose}>
                Cancel
              </Button>
              <Button color="primary" isLoading={saving} onPress={() => save(onClose)}>
                {editing ? "Save" : "Create"}
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
