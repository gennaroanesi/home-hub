// A reminder's sections (homeReminder.blocks, lib/reminder-blocks.ts): each
// a title, the read tool that feeds it with its input, how to write it, and
// whether its text goes in exactly. Janet writes the message from these and
// the reminder's prompt when it fires. Used by the reminder modal.

import React, { useState } from "react";
import { Button } from "@heroui/button";
import { Checkbox } from "@heroui/checkbox";
import { Input, Textarea } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import { FaArrowDown, FaArrowUp, FaPlus, FaTrash } from "react-icons/fa";

import { BLOCK_TOOLS, blockLabel, newBlockId, type ReminderBlock } from "@/lib/reminder-blocks";

const OTHER = "__other";
const NONE = "__none";

function inputText(input: ReminderBlock["input"]): string {
  return input && Object.keys(input).length ? JSON.stringify(input, null, 2) : "";
}

function BlockCard({
  block,
  onChange,
  onMove,
  onRemove,
  first,
  last,
}: {
  block: ReminderBlock;
  onChange: (b: ReminderBlock) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
  first: boolean;
  last: boolean;
}) {
  const [open, setOpen] = useState(!block.title);
  const [inputDraft, setInputDraft] = useState(inputText(block.input));
  const [inputError, setInputError] = useState<string | null>(null);
  const known = BLOCK_TOOLS.find((t) => t.tool === block.tool);
  const toolKey = !block.tool ? NONE : known ? known.tool : OTHER;

  function commitInput(text: string) {
    setInputDraft(text);
    if (!text.trim()) {
      setInputError(null);
      onChange({ ...block, input: null });
      return;
    }
    try {
      const v = JSON.parse(text);
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("an object, like {\"ledger\": \"household\"}");
      setInputError(null);
      onChange({ ...block, input: v });
    } catch (e) {
      setInputError(`Not valid: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return (
    <div className={`rounded-medium border border-default-200 ${block.enabled === false ? "opacity-60" : ""}`}>
      <div className="flex items-center gap-2 px-3 py-2">
        <Checkbox size="sm" isSelected={block.enabled !== false} onValueChange={(on) => onChange({ ...block, enabled: on ? null : false })} aria-label="Include this section" />
        <button type="button" className="flex-1 text-left text-sm" onClick={() => setOpen(!open)}>
          <span className="font-medium">{block.title || "New section"}</span>
          <span className="text-default-400"> {blockLabel(block).slice(block.title.length)}</span>
        </button>
        <Button size="sm" isIconOnly variant="light" isDisabled={first} onPress={() => onMove(-1)} aria-label="Move up">
          <FaArrowUp />
        </Button>
        <Button size="sm" isIconOnly variant="light" isDisabled={last} onPress={() => onMove(1)} aria-label="Move down">
          <FaArrowDown />
        </Button>
        <Button size="sm" isIconOnly variant="light" color="danger" onPress={onRemove} aria-label="Remove section">
          <FaTrash />
        </Button>
      </div>
      {open && (
        <div className="space-y-2 px-3 pb-3">
          <Input size="sm" label="Title" value={block.title} onValueChange={(title) => onChange({ ...block, title })} />
          <div className="grid sm:grid-cols-2 gap-2">
            <Select
              size="sm"
              label="Data from"
              selectedKeys={[toolKey]}
              onChange={(e) => {
                const k = e.target.value;
                if (!k) return;
                if (k === NONE) onChange({ ...block, tool: null, input: null, verbatim: null });
                else if (k === OTHER) onChange({ ...block, tool: block.tool && !known ? block.tool : "" });
                else {
                  const t = BLOCK_TOOLS.find((x) => x.tool === k)!;
                  onChange({ ...block, tool: t.tool, input: t.input ?? null, title: block.title || t.label });
                  setInputDraft(inputText(t.input ?? null));
                }
              }}
              description={known?.hint}
            >
              {[<SelectItem key={NONE}>Nothing (instructions only)</SelectItem>, ...BLOCK_TOOLS.map((t) => <SelectItem key={t.tool}>{t.label}</SelectItem>), <SelectItem key={OTHER}>Another tool…</SelectItem>]}
            </Select>
            {toolKey === OTHER && (
              <Input size="sm" label="Tool" placeholder="list_finance_goals" value={block.tool ?? ""} onValueChange={(tool) => onChange({ ...block, tool })} description="Any of Janet's read tools (list_… / get_…)" />
            )}
          </div>
          {block.tool ? (
            <Textarea
              size="sm"
              label="Tool input (JSON, optional)"
              placeholder='{"ledger": "household"}'
              description={inputError ?? "{{today}}, {{today+1}}… are filled in with the date when it runs; before a trip / flight / hotel, {{tripId}}, {{legId}}, {{reservationId}} and {{lead}} with that one."}
              isInvalid={!!inputError}
              minRows={1}
              value={inputDraft}
              onValueChange={commitInput}
              classNames={{ input: "font-mono text-xs" }}
            />
          ) : null}
          <Textarea
            size="sm"
            label="How to write it"
            placeholder="One line: temperature, wind if notable, conditions."
            minRows={2}
            value={block.instructions ?? ""}
            onValueChange={(instructions) => onChange({ ...block, instructions })}
          />
          {block.tool && (
            <Checkbox size="sm" isSelected={!!block.verbatim} onValueChange={(on) => onChange({ ...block, verbatim: on || null })}>
              Put the tool&apos;s text in exactly (exact figures, e.g. the money heads-up)
            </Checkbox>
          )}
        </div>
      )}
    </div>
  );
}

export function ReminderBlocksEditor({ value, onChange }: { value: ReminderBlock[]; onChange: (next: ReminderBlock[]) => void }) {
  const set = (i: number, b: ReminderBlock) => onChange(value.map((x, j) => (j === i ? b : x)));
  const move = (i: number, dir: -1 | 1) => {
    const next = [...value];
    const [b] = next.splice(i, 1);
    next.splice(i + dir, 0, b);
    onChange(next);
  };
  return (
    <div className="space-y-2">
      {value.map((b, i) => (
        <BlockCard
          key={b.id}
          block={b}
          first={i === 0}
          last={i === value.length - 1}
          onChange={(nb) => set(i, nb)}
          onMove={(dir) => move(i, dir)}
          onRemove={() => onChange(value.filter((_, j) => j !== i))}
        />
      ))}
      <Button size="sm" variant="flat" startContent={<FaPlus />} onPress={() => onChange([...value, { id: newBlockId(value), title: "" }])}>
        Add section
      </Button>
    </div>
  );
}
