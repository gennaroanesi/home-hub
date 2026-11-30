"use client";

// The Features section of a household member's profile (/admin/people):
// what they take part in (lib/person-features.ts), with Adult / Teen / Kid /
// Baby shortcuts that tick the boxes. The phone has the same section in
// HouseholdMemberFormModal.

import React from "react";
import { Button } from "@heroui/button";
import { Switch } from "@heroui/switch";

import {
  PERSON_FEATURES,
  PERSON_FEATURE_LABELS,
  PERSON_PRESETS,
  PERSON_PRESET_FEATURES,
  presetOf,
  type PersonFeature,
} from "@/lib/person-features";

export function PersonFeaturesEditor({ value, onChange }: { value: PersonFeature[]; onChange: (next: PersonFeature[]) => void }) {
  const preset = presetOf(value);
  const toggle = (f: PersonFeature, on: boolean) => onChange(PERSON_FEATURES.filter((x) => (x === f ? on : value.includes(x))));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="text-xs text-default-500 mr-1">Start from</span>
        {PERSON_PRESETS.map((k) => (
          <Button
            key={k}
            size="sm"
            variant={preset === k ? "solid" : "flat"}
            color={preset === k ? "primary" : "default"}
            className="h-7 min-w-0 px-3"
            onPress={() => onChange([...PERSON_PRESET_FEATURES[k].features])}
          >
            {PERSON_PRESET_FEATURES[k].label}
          </Button>
        ))}
      </div>
      {PERSON_FEATURES.map((f) => (
        <Switch key={f} size="sm" isSelected={value.includes(f)} onValueChange={(on) => toggle(f, on)}>
          <span className="text-sm">{PERSON_FEATURE_LABELS[f].label}</span>
          <span className="block text-xs text-default-400">{PERSON_FEATURE_LABELS[f].hint}</span>
        </Switch>
      ))}
    </div>
  );
}
