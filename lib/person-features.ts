// What each household member takes part in (homePerson.features), so a baby
// isn't asked whether they're at the office and a teenager can have a closet
// but no personal budget. Every screen asks `hasFeature`, never the login or
// the raw field.
//
// `features` null = not set up yet: today's behavior, from the login. With a
// login, the adult set; without (a kid), care, wardrobe and chores, plus
// finance when `showInFinance` was switched on. Once saved from the profile's
// Features section, the list is exactly what's ticked ([] = none).
//
// The presets (Adult / Teen / Kid / Baby) only tick boxes in the editor;
// they aren't stored.

import { isHouseholdMember } from "./household";

export const PERSON_FEATURES = ["WORK", "CARE", "FINANCE", "WARDROBE", "CHORES", "BOTH"] as const;
export type PersonFeature = (typeof PERSON_FEATURES)[number];

export const PERSON_FEATURE_LABELS: Record<PersonFeature, { label: string; hint: string }> = {
  WORK: { label: "Office / home", hint: "Week planner picker, calendar stripe and the “not set” nudge" },
  CARE: { label: "Care", hint: "Daycare, nanny, with us or family, per day" },
  FINANCE: { label: "Finance", hint: "Personal budget, paychecks, finance people lists" },
  WARDROBE: { label: "Wardrobe", hint: "Closet, outfit suggestions, trip looks" },
  CHORES: { label: "Chores / tasks", hint: "Can be assigned tasks and reminders" },
  BOTH: { label: "Counts in “both”", hint: "“Both” / the adults: assignments, notes, invoices" },
};

export const PERSON_PRESETS = ["ADULT", "TEEN", "KID", "BABY"] as const;
export type PersonPreset = (typeof PERSON_PRESETS)[number];

export const PERSON_PRESET_FEATURES: Record<PersonPreset, { label: string; features: PersonFeature[] }> = {
  ADULT: { label: "Adult", features: ["WORK", "FINANCE", "WARDROBE", "CHORES", "BOTH"] },
  TEEN: { label: "Teen", features: ["WARDROBE", "CHORES"] },
  KID: { label: "Kid", features: ["CARE", "WARDROBE", "CHORES"] },
  BABY: { label: "Baby", features: ["CARE"] },
};

export interface FeaturePerson {
  features?: (string | null)[] | null;
  cognitoUsername?: string | null;
  showInFinance?: boolean | null;
}

/** The person's features: as saved, else the defaults from their login. */
export function personFeatures(p: FeaturePerson): PersonFeature[] {
  if (Array.isArray(p.features)) {
    return PERSON_FEATURES.filter((f) => p.features!.includes(f));
  }
  if (p.cognitoUsername) return [...PERSON_PRESET_FEATURES.ADULT.features];
  const out: PersonFeature[] = ["CARE", "WARDROBE", "CHORES"];
  if (p.showInFinance === true) out.push("FINANCE");
  return PERSON_FEATURES.filter((f) => out.includes(f));
}

export function hasFeature(p: FeaturePerson | null | undefined, feature: PersonFeature): boolean {
  return !!p && personFeatures(p).includes(feature);
}

/** The preset a feature set matches exactly, if any (to highlight it in the editor). */
export function presetOf(features: PersonFeature[]): PersonPreset | null {
  const key = [...features].sort().join(",");
  return PERSON_PRESETS.find((k) => [...PERSON_PRESET_FEATURES[k].features].sort().join(",") === key) ?? null;
}

/**
 * Who a task / reminder can go to: contacts and anyone outside the household
 * as before, and household members with the CHORES feature (not a baby).
 */
export function choresAssignable<P extends FeaturePerson & { groups?: (string | null)[] | null; active?: boolean | null }>(people: P[]): P[] {
  return people.filter((p) => !isHouseholdMember(p) || hasFeature(p, "CHORES"));
}

// ── Care status (CARE feature), stored in homeCalendarDay.status ─────────────

export const CARE_STATUSES = ["DAYCARE", "NANNY", "WITH_US", "FAMILY_CARE"] as const;
export type CareStatus = (typeof CARE_STATUSES)[number];
export const CARE_STATUS_LABELS: Record<CareStatus, string> = {
  DAYCARE: "Daycare",
  NANNY: "Nanny",
  WITH_US: "With us",
  FAMILY_CARE: "Family",
};

export function isCareStatus(s: string | null | undefined): s is CareStatus {
  return (CARE_STATUSES as readonly string[]).includes(s ?? "");
}
