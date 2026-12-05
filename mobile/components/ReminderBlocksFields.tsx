// A reminder's sections on the phone (homeReminder.blocks,
// lib/reminder-blocks.ts), like the web's ReminderBlocksEditor: each a
// title, the read tool that feeds it with its input, how to write it, and
// whether its text goes in exactly. Janet writes the message from these and
// the reminder's prompt when it fires.

import { useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { ACCENT, Chip, DANGER, fs } from "./finance/ui";
import { Field, Input, ff } from "./finance/form";
import { BLOCK_TOOLS, blockLabel, newBlockId, type ReminderBlock } from "../../lib/reminder-blocks";

const inputText = (input: ReminderBlock["input"]) => (input && Object.keys(input).length ? JSON.stringify(input) : "");

function BlockRow({ block, onChange, onMove, onRemove, first, last }: { block: ReminderBlock; onChange: (b: ReminderBlock) => void; onMove: (dir: -1 | 1) => void; onRemove: () => void; first: boolean; last: boolean }) {
  const [open, setOpen] = useState(!block.title);
  const [inputDraft, setInputDraft] = useState(inputText(block.input));
  const [inputError, setInputError] = useState<string | null>(null);
  const known = BLOCK_TOOLS.find((t) => t.tool === block.tool);
  const [other, setOther] = useState(!!block.tool && !known);

  function commitInput(text: string) {
    setInputDraft(text);
    if (!text.trim()) {
      setInputError(null);
      onChange({ ...block, input: null });
      return;
    }
    try {
      const v = JSON.parse(text);
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("use an object");
      setInputError(null);
      onChange({ ...block, input: v });
    } catch (e) {
      setInputError(`Not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return (
    <View style={{ borderWidth: 1, borderColor: "#e5e5e5", borderRadius: 10, marginBottom: 8, opacity: block.enabled === false ? 0.6 : 1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 10 }}>
        <Switch value={block.enabled !== false} onValueChange={(on) => onChange({ ...block, enabled: on ? null : false })} />
        <Pressable style={{ flex: 1 }} onPress={() => setOpen(!open)}>
          <Text style={{ fontSize: 15, fontWeight: "600" }} numberOfLines={1}>
            {block.title || "New section"}
          </Text>
          <Text style={ff.hint} numberOfLines={1}>
            {blockLabel(block).slice(block.title.length).replace(/^ · /, "") || "instructions only"}
          </Text>
        </Pressable>
        <Pressable onPress={() => onMove(-1)} disabled={first} hitSlop={6} style={first && { opacity: 0.3 }}>
          <Ionicons name="arrow-up" size={18} color={ACCENT} />
        </Pressable>
        <Pressable onPress={() => onMove(1)} disabled={last} hitSlop={6} style={last && { opacity: 0.3 }}>
          <Ionicons name="arrow-down" size={18} color={ACCENT} />
        </Pressable>
        <Pressable onPress={onRemove} hitSlop={6}>
          <Ionicons name="trash-outline" size={18} color={DANGER} />
        </Pressable>
      </View>
      {open && (
        <View style={{ paddingHorizontal: 10, paddingBottom: 10 }}>
          <Field label="Title">
            <Input value={block.title} onChangeText={(title) => onChange({ ...block, title })} placeholder="Weather" />
          </Field>
          <Field label="Data from" hint={known?.hint}>
            <View style={fs.chipRow}>
              <Chip
                label="Nothing"
                on={!block.tool && !other}
                onPress={() => {
                  setOther(false);
                  onChange({ ...block, tool: null, input: null, verbatim: null });
                }}
              />
              {BLOCK_TOOLS.map((t) => (
                <Chip
                  key={t.tool}
                  label={t.label}
                  on={!other && block.tool === t.tool}
                  onPress={() => {
                    setOther(false);
                    onChange({ ...block, tool: t.tool, input: t.input ?? null, title: block.title || t.label });
                    setInputDraft(inputText(t.input ?? null));
                  }}
                />
              ))}
              <Chip label="Another tool…" on={other} onPress={() => setOther(true)} />
            </View>
          </Field>
          {other && (
            <Field label="Tool" hint="Any of Janet's read tools (list_… / get_…)">
              <Input value={block.tool ?? ""} onChangeText={(tool) => onChange({ ...block, tool })} autoCapitalize="none" autoCorrect={false} placeholder="list_finance_goals" />
            </Field>
          )}
          {!!block.tool && (
            <Field label="Tool input (JSON, optional)" hint={inputError ?? "{{today}}, {{today+1}}… are filled in with the date when it runs; before a trip / flight / hotel, {{tripId}}, {{legId}}, {{reservationId}} and {{lead}} with that one."}>
              <Input value={inputDraft} onChangeText={commitInput} autoCapitalize="none" autoCorrect={false} placeholder='{"ledger": "household"}' multiline />
            </Field>
          )}
          <Field label="How to write it">
            <Input value={block.instructions ?? ""} onChangeText={(instructions) => onChange({ ...block, instructions })} placeholder="One line: temperature, wind if notable, conditions." multiline />
          </Field>
          {!!block.tool && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Switch value={!!block.verbatim} onValueChange={(on) => onChange({ ...block, verbatim: on || null })} />
              <Text style={{ flex: 1, fontSize: 14 }}>Put the tool&apos;s text in exactly (exact figures, e.g. money)</Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

export function ReminderBlocksFields({ value, onChange }: { value: ReminderBlock[]; onChange: (next: ReminderBlock[]) => void }) {
  const move = (i: number, dir: -1 | 1) => {
    const next = [...value];
    const [b] = next.splice(i, 1);
    next.splice(i + dir, 0, b);
    onChange(next);
  };
  return (
    <Field label="Sections" hint="Each section loads its data when the reminder fires; Janet writes it up following the instructions below.">
      {value.map((b, i) => (
        <BlockRow
          key={b.id}
          block={b}
          first={i === 0}
          last={i === value.length - 1}
          onChange={(nb) => onChange(value.map((x, j) => (j === i ? nb : x)))}
          onMove={(dir) => move(i, dir)}
          onRemove={() => onChange(value.filter((_, j) => j !== i))}
        />
      ))}
      <Pressable onPress={() => onChange([...value, { id: newBlockId(value), title: "" }])} style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6 }}>
        <Ionicons name="add-circle-outline" size={20} color={ACCENT} />
        <Text style={{ color: ACCENT, fontWeight: "600" }}>Add section</Text>
      </Pressable>
    </Field>
  );
}
