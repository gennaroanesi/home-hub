// A filter box for long rows of chips (accounts, spend groups, providers…):
// past SEARCH_AFTER options, a box appears above the chips and narrows them
// to the ones whose label has every word typed. Picked chips always stay
// visible so a choice never disappears. OptionSheet (wardrobe/shared) does
// the same for sheets.

import React, { useState } from "react";
import { StyleSheet, TextInput } from "react-native";

export const SEARCH_AFTER = 12;

export function chipMatches(label: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const l = label.toLowerCase();
  return words.every((w) => l.includes(w));
}

/** `box` goes above the chips (null when the list is short); render `shown` instead of `items`. */
export function useChipSearch<T>(items: T[], labelOf: (t: T) => string, isOn: (t: T) => boolean = () => false) {
  const [query, setQuery] = useState("");
  const searchable = items.length > SEARCH_AFTER;
  const shown = searchable && query.trim() ? items.filter((t) => isOn(t) || chipMatches(labelOf(t), query)) : items;
  const box = searchable ? (
    <TextInput
      value={query}
      onChangeText={setQuery}
      placeholder={`Search ${items.length}…`}
      placeholderTextColor="#999"
      autoCorrect={false}
      autoCapitalize="none"
      clearButtonMode="while-editing"
      style={styles.search}
    />
  ) : null;
  return { box, shown };
}

const styles = StyleSheet.create({
  search: { borderWidth: 1, borderColor: "#e5e5e5", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 14, color: "#111", marginBottom: 6, width: "100%" },
});
