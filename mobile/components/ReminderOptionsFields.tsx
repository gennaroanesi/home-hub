// What the morning summary includes and how its money part decides what's
// worth saying (homeReminder.options, lib/reminder-options.ts): shown in the
// reminder form when the built-in content is the morning summary. Same
// settings as the web modal's MorningSummaryOptionsEditor.

import { View } from "react-native";

import { Chip, fs } from "./finance/ui";
import { Field, Input } from "./finance/form";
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
} from "../../lib/reminder-options";

const short = (label: string) => label.split(" (")[0];

export function MorningSummaryOptionsFields({ value, onChange }: { value: ReminderOptions; onChange: (next: ReminderOptions) => void }) {
  const money = moneyOptions(value);
  const toggleSection = (s: (typeof SUMMARY_SECTIONS)[number]) => onChange({ ...value, sections: { ...(value.sections ?? {}), [s]: !sectionOn(value, s) } });
  const setMoney = <K extends keyof MoneyOptions>(k: K, v: MoneyOptions[K]) => onChange({ ...value, money: { ...(value.money ?? {}), [k]: v } });
  const moneyOn = money.household || money.personal;

  return (
    <>
      <Field label="Sections" hint="Tap to leave a section out of the morning message.">
        <View style={fs.chipRow}>
          {SUMMARY_SECTIONS.map((s) => (
            <Chip key={s} label={short(SUMMARY_SECTION_LABELS[s])} on={sectionOn(value, s)} onPress={() => toggleSection(s)} />
          ))}
        </View>
      </Field>
      <Field label="Money" hint="Household: the *Money* section in the group message. Personal: a private push to each adult, only when something needs attention.">
        <View style={fs.chipRow}>
          <Chip label="Household" on={money.household} onPress={() => setMoney("household", !money.household)} />
          <Chip label="Personal heads-up" on={money.personal} onPress={() => setMoney("personal", !money.personal)} />
        </View>
      </Field>
      {moneyOn && (
        <Field label="Money mentions">
          <View style={fs.chipRow}>
            {(["due", "late", "lowBalance", "hotLines"] as const).map((k) => (
              <Chip key={k} label={MONEY_OPTION_LABELS[k]} on={money[k]} onPress={() => setMoney(k, !money[k])} />
            ))}
          </View>
        </Field>
      )}
      {moneyOn && money.lowBalance && (
        <Field label="Look for dips within (days)">
          <Input
            keyboardType="number-pad"
            defaultValue={String(money.lowWithinDays)}
            onEndEditing={(e) => setMoney("lowWithinDays", Math.min(60, Math.max(1, Math.round(Number(e.nativeEvent.text) || MONEY_DEFAULTS.lowWithinDays))))}
          />
        </Field>
      )}
      {moneyOn && money.hotLines && (
        <Field label="Running hot at (% of the line)" hint="Early in the month; over 100% always shows.">
          <Input
            keyboardType="number-pad"
            defaultValue={String(Math.round(money.hotShare * 100))}
            onEndEditing={(e) => setMoney("hotShare", Math.min(1, Math.max(0.5, (Number(e.nativeEvent.text) || MONEY_DEFAULTS.hotShare * 100) / 100)))}
          />
        </Field>
      )}
    </>
  );
}

/** The week plan message (WEEK_PLAN): what it lists, and whether it still goes once the week is reviewed. Same as the web's WeekPlanOptionsEditor. */
export function WeekPlanOptionsFields({ value, onChange }: { value: ReminderOptions; onChange: (next: ReminderOptions) => void }) {
  const week = weekOptions(value);
  const toggle = (k: keyof WeekOptions) => onChange({ ...value, week: { ...(value.week ?? {}), [k]: !week[k] } });
  return (
    <>
      <Field label="The week at a glance" hint="Tap to leave something out of the week message.">
        <View style={fs.chipRow}>
          {WEEK_GLANCE_KEYS.map((k) => (
            <Chip key={k} label={short(WEEK_OPTION_LABELS[k])} on={week[k]} onPress={() => toggle(k)} />
          ))}
        </View>
      </Field>
      <Field label="Needs a decision">
        <View style={fs.chipRow}>
          {WEEK_DECISION_KEYS.map((k) => (
            <Chip key={k} label={WEEK_OPTION_LABELS[k]} on={week[k]} onPress={() => toggle(k)} />
          ))}
        </View>
      </Field>
      <Field label="Once the week is reviewed">
        <View style={fs.chipRow}>
          <Chip label="Skip it" on={!week.sendIfReviewed} onPress={() => week.sendIfReviewed && toggle("sendIfReviewed")} />
          <Chip label="Send anyway" on={week.sendIfReviewed} onPress={() => !week.sendIfReviewed && toggle("sendIfReviewed")} />
        </View>
      </Field>
    </>
  );
}
