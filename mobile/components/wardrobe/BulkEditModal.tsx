// Edit several closet pieces at once (Closet → Select → Edit) — the native
// twin of the web BulkEditModal. A field left unpicked / empty stays as it
// is on every piece (lib/wardrobe-bulk.ts, update_wardrobe_items).

import { useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";

import {
  FORMALITIES,
  FORMALITY_LABELS,
  SEASONS,
  SEASON_LABELS,
  WARDROBE_STATUSES,
  WARDROBE_STATUS_LABELS,
  categoryLeaf,
  categoryTree,
  topCategory,
} from "../../../lib/wardrobe";
import { BULK_TEXT_FIELDS, BULK_TEXT_LABELS, EMPTY_BULK_DRAFT, bulkChanges, type BulkChanges, type BulkEditDraft } from "../../../lib/wardrobe-bulk";
import { formStyles as s } from "../person-form-styles";

export function BulkEditModal({
  visible,
  count,
  categories,
  saving,
  onClose,
  onApply,
}: {
  visible: boolean;
  count: number;
  categories: string[];
  saving: boolean;
  onClose: () => void;
  onApply: (changes: BulkChanges) => void;
}) {
  const [d, setD] = useState<BulkEditDraft>(EMPTY_BULK_DRAFT);
  useEffect(() => {
    if (visible) setD(EMPTY_BULK_DRAFT);
  }, [visible]);
  const changes = bulkChanges(d);
  const nothing = !Object.keys(changes).length;
  const tree = categoryTree(categories);
  const openTop = d.category ? tree.find((t) => t.name.toLowerCase() === topCategory(d.category).toLowerCase()) : undefined;

  // Tap a chip to set it, again to leave the field as is.
  const chips = <K extends "status" | "season" | "formality">(key: K, values: readonly string[], label: (v: string) => string) => (
    <View style={s.chipRow}>
      {values.map((v) => {
        const on = d[key] === v;
        return (
          <Pressable key={v} onPress={() => setD({ ...d, [key]: on ? "" : v })} style={[s.chip, on && s.chipOn]} disabled={saving}>
            <Text style={[s.chipText, on && s.chipTextOn]}>{label(v)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
  // A top-level chip lights while anything inside it is picked; tapping the picked one again leaves the category as is.
  const catChip = (v: string, label: string, top = false) => {
    const exact = d.category.toLowerCase() === v.toLowerCase();
    const lit = top ? topCategory(d.category).toLowerCase() === v.toLowerCase() : exact;
    return (
      <Pressable key={`${v}${top ? "" : "#"}`} onPress={() => setD({ ...d, category: exact ? "" : v })} style={[s.chip, lit && s.chipOn]} disabled={saving}>
        <Text style={[s.chipText, lit && s.chipTextOn]}>{label}</Text>
      </Pressable>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={s.header}>
          <Pressable onPress={onClose} disabled={saving}>
            <Text style={s.cancel}>Cancel</Text>
          </Pressable>
          <Text style={s.headerTitle}>
            Edit {count} piece{count === 1 ? "" : "s"}
          </Text>
          <Pressable onPress={() => onApply(changes)} disabled={saving || nothing}>
            {saving ? <ActivityIndicator /> : <Text style={[s.save, nothing && s.disabled]}>Apply</Text>}
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
          <Text style={s.hint}>Only what you pick changes; anything left unpicked stays as it is on each piece.</Text>

          <Text style={s.label}>Move to</Text>
          <View style={s.chipRow}>{tree.map((t) => catChip(t.name, t.name, true))}</View>
          {openTop && openTop.subs.length > 0 && (
            <View style={[s.chipRow, { marginTop: 4 }]}>
              {catChip(openTop.name, `Just ${openTop.name.toLowerCase()}`)}
              {openTop.subs.map((c) => catChip(c, categoryLeaf(c)))}
            </View>
          )}

          <Text style={s.label}>Status</Text>
          {chips("status", WARDROBE_STATUSES, (v) => WARDROBE_STATUS_LABELS[v as keyof typeof WARDROBE_STATUS_LABELS])}
          <Text style={s.label}>Season</Text>
          {chips("season", SEASONS, (v) => SEASON_LABELS[v as keyof typeof SEASON_LABELS])}
          <Text style={s.label}>Formality</Text>
          {chips("formality", [...FORMALITIES, "NONE"], (v) => (v === "NONE" ? "None (clear)" : FORMALITY_LABELS[v as keyof typeof FORMALITY_LABELS]))}

          {BULK_TEXT_FIELDS.map((k) => (
            <View key={k} style={{ gap: 8 }}>
              <Text style={s.label}>{BULK_TEXT_LABELS[k]}</Text>
              <TextInput
                style={s.input}
                value={d.text[k] ?? ""}
                onChangeText={(v) => setD({ ...d, text: { ...d.text, [k]: v } })}
                placeholder="Leave as is"
                placeholderTextColor="#999"
                editable={!saving}
              />
            </View>
          ))}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}
