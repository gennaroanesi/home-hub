"use client";

// Pickers for lists that grow past ~10 entries (accounts, trips, rooms,
// albums, people, categories…): you type to narrow them down instead of
// scrolling. Matching is word by word, in any order ("print fil" finds
// "3D printing › Filament"). Short fixed lists (statuses, kinds) stay plain
// Selects.

import React, { useMemo, useState } from "react";
import { Autocomplete, AutocompleteItem, Chip } from "@heroui/react";

import { categoryMatches } from "@/lib/inventory";

export type SearchOption = {
  key: string;
  label: string;
  /** Shown faintly after the label (a date range, a floor…), and searchable. */
  detail?: string;
  /** Second line under the label. */
  description?: string;
  /** Searched as well, never shown (an invoice's items). */
  keywords?: string;
};

type Common = {
  label?: string;
  "aria-label"?: string;
  placeholder?: string;
  description?: React.ReactNode;
  options: SearchOption[];
  size?: "sm" | "md" | "lg";
  className?: string;
  isDisabled?: boolean;
  isLoading?: boolean;
  isRequired?: boolean;
  emptyContent?: string;
};

const textOf = (o: SearchOption) => (o.detail ? `${o.label} · ${o.detail}` : o.label);

function item(o: SearchOption) {
  return (
    <AutocompleteItem key={o.key} textValue={textOf(o)} description={o.description}>
      {o.label}
      {o.detail && <span className="text-default-400 text-xs"> · {o.detail}</span>}
    </AutocompleteItem>
  );
}

/** One choice. `value` "" = nothing picked; clearing the box calls onChange(""). */
/** The filter: label and detail, plus the option's description and keywords when it has them. */
function useMatcher(options: SearchOption[]) {
  const extra = useMemo(() => new Map(options.filter((o) => o.keywords || o.description).map((o) => [textOf(o), `${o.description ?? ""} ${o.keywords ?? ""}`])), [options]);
  return (text: string, input: string) => categoryMatches(text, input) || (extra.has(text) && categoryMatches(`${text} ${extra.get(text)}`, input));
}

export function SearchSelect({ value, onChange, options, emptyContent = "Nothing matches", ...p }: Common & { value: string; onChange: (key: string) => void }) {
  const matches = useMatcher(options);
  return (
    <Autocomplete
      label={p.label}
      aria-label={p["aria-label"] ?? p.label}
      placeholder={p.placeholder ?? "Type to search"}
      description={p.description}
      size={p.size}
      className={p.className}
      isDisabled={p.isDisabled}
      isLoading={p.isLoading}
      isRequired={p.isRequired}
      selectedKey={value || null}
      onSelectionChange={(k) => onChange(k == null ? "" : String(k))}
      defaultFilter={matches}
      listboxProps={{ emptyContent }}
    >
      {options.map(item)}
    </Autocomplete>
  );
}

/** Several choices: the picked ones as removable chips, a search box to add more. Keeps the order they were picked in. */
export function SearchMultiSelect({ value, onChange, options, emptyContent = "Nothing matches", ...p }: Common & { value: string[]; onChange: (keys: string[]) => void }) {
  const [text, setText] = useState("");
  const byKey = useMemo(() => new Map(options.map((o) => [o.key, o])), [options]);
  const left = options.filter((o) => !value.includes(o.key));
  const matches = useMatcher(options);
  return (
    <div className={`flex flex-col gap-1.5 ${p.className ?? ""}`}>
      <Autocomplete
        label={p.label}
        aria-label={p["aria-label"] ?? p.label}
        placeholder={p.placeholder ?? (value.length ? "Add another…" : "Type to search")}
        description={p.description}
        size={p.size}
        isDisabled={p.isDisabled}
        isLoading={p.isLoading}
        isRequired={p.isRequired && !value.length}
        inputValue={text}
        onInputChange={setText}
        selectedKey={null}
        onSelectionChange={(k) => {
          if (k != null && !value.includes(String(k))) onChange([...value, String(k)]);
          setText("");
        }}
        defaultFilter={matches}
        listboxProps={{ emptyContent: left.length ? emptyContent : "All picked" }}
      >
        {left.map(item)}
      </Autocomplete>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {value.map((k) => (
            <Chip key={k} size="sm" variant="flat" onClose={p.isDisabled ? undefined : () => onChange(value.filter((x) => x !== k))}>
              {byKey.get(k)?.label ?? k}
            </Chip>
          ))}
        </div>
      )}
    </div>
  );
}
