// What the morning summary includes and how its money part decides what's
// worth saying (homeReminder.options, lib/reminder-options.ts). Shown in the
// reminder modal when the built-in content is MORNING_SUMMARY; the week plan's
// (WEEK_PLAN) below.

import React from "react";
import { Checkbox } from "@heroui/checkbox";
import { Input } from "@heroui/input";

import {
  MONEY_DEFAULTS,
  MONEY_OPTION_LABELS,
  SUMMARY_SECTIONS,
  SUMMARY_SECTION_LABELS,
  moneyOptions,
  sectionOn,
  WEEK_DECISION_KEYS,
  WEEK_GLANCE_KEYS,
  WEEK_OPTION_LABELS,
  weekOptions,
  type MoneyOptions,
  type ReminderOptions,
  type WeekOptions,
} from "@/lib/reminder-options";

export function MorningSummaryOptionsEditor({ value, onChange }: { value: ReminderOptions; onChange: (next: ReminderOptions) => void }) {
  const money = moneyOptions(value);
  const setSection = (s: (typeof SUMMARY_SECTIONS)[number], on: boolean) => onChange({ ...value, sections: { ...(value.sections ?? {}), [s]: on } });
  const setMoney = <K extends keyof MoneyOptions>(k: K, v: MoneyOptions[K]) => onChange({ ...value, money: { ...(value.money ?? {}), [k]: v } });
  const moneyOn = money.household || money.personal;

  return (
    <div className="space-y-3 rounded-medium border border-default-200 p-3">
      <div>
        <p className="text-sm font-medium">Sections</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 mt-1">
          {SUMMARY_SECTIONS.map((s) => (
            <Checkbox key={s} size="sm" isSelected={sectionOn(value, s)} onValueChange={(on) => setSection(s, on)}>
              {SUMMARY_SECTION_LABELS[s]}
            </Checkbox>
          ))}
        </div>
      </div>
      <div>
        <p className="text-sm font-medium">Money</p>
        <div className="flex flex-col gap-1 mt-1">
          <Checkbox size="sm" isSelected={money.household} onValueChange={(on) => setMoney("household", on)}>
            {MONEY_OPTION_LABELS.household}
          </Checkbox>
          <Checkbox size="sm" isSelected={money.personal} onValueChange={(on) => setMoney("personal", on)}>
            {MONEY_OPTION_LABELS.personal}
          </Checkbox>
        </div>
        {moneyOn && (
          <>
            <p className="text-xs text-default-500 mt-2">What it mentions</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 mt-1">
              {(["due", "late", "lowBalance", "hotLines"] as const).map((k) => (
                <Checkbox key={k} size="sm" isSelected={money[k]} onValueChange={(on) => setMoney(k, on)}>
                  {MONEY_OPTION_LABELS[k]}
                </Checkbox>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 mt-2">
              {money.lowBalance && (
                <Input
                  size="sm"
                  type="number"
                  min={1}
                  max={60}
                  label="Look for dips within (days)"
                  value={String(money.lowWithinDays)}
                  onValueChange={(v) => setMoney("lowWithinDays", Math.min(60, Math.max(1, Math.round(Number(v) || MONEY_DEFAULTS.lowWithinDays))))}
                  className="w-56"
                />
              )}
              {money.hotLines && (
                <Input
                  size="sm"
                  type="number"
                  min={50}
                  max={100}
                  label="Running hot at (% of the line)"
                  description="Early in the month; over 100% always shows"
                  value={String(Math.round(money.hotShare * 100))}
                  onValueChange={(v) => setMoney("hotShare", Math.min(1, Math.max(0.5, (Number(v) || MONEY_DEFAULTS.hotShare * 100) / 100)))}
                  className="w-56"
                />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** The week plan message (WEEK_PLAN): what it lists, and whether it still goes once the week is reviewed. */
export function WeekPlanOptionsEditor({ value, onChange }: { value: ReminderOptions; onChange: (next: ReminderOptions) => void }) {
  const week = weekOptions(value);
  const set = (k: keyof WeekOptions, on: boolean) => onChange({ ...value, week: { ...(value.week ?? {}), [k]: on } });
  const group = (title: string, keys: readonly (keyof WeekOptions)[]) => (
    <div>
      <p className="text-sm font-medium">{title}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 mt-1">
        {keys.map((k) => (
          <Checkbox key={k} size="sm" isSelected={week[k]} onValueChange={(on) => set(k, on)}>
            {WEEK_OPTION_LABELS[k]}
          </Checkbox>
        ))}
      </div>
    </div>
  );
  return (
    <div className="space-y-3 rounded-medium border border-default-200 p-3">
      {group("The week at a glance", WEEK_GLANCE_KEYS)}
      {group("Needs a decision", WEEK_DECISION_KEYS)}
      <Checkbox size="sm" isSelected={week.sendIfReviewed} onValueChange={(on) => set("sendIfReviewed", on)}>
        {WEEK_OPTION_LABELS.sendIfReviewed}
      </Checkbox>
    </div>
  );
}
