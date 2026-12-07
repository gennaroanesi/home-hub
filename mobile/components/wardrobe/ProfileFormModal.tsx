// Per-person closet settings — the native twin of the web ProfileModal:
// category list (order, presets, custom), the style brief the suggester and
// trip planner follow, and the try-on fit preferences + reference photos
// (up to 3; the first is the default).

import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";

import { getClient } from "../../lib/amplify";
import { resizedImageUrl } from "../../lib/image";
import { formStyles } from "../person-form-styles";
import {
  CATEGORY_PRESETS,
  CATEGORY_SEP,
  addCategory,
  applyCategoryRename,
  categoryLeaf,
  categoryTree,
  moveSubCategory,
  moveTopCategory,
  planCategoryRename,
  removeCategory,
  sameCategory,
} from "../../../lib/wardrobe";
import { callOp } from "../../lib/ops";
import { ACCENT, choosePhotoSource, type WardrobeProfile } from "./shared";

interface Props {
  visible: boolean;
  personId: string;
  personName: string;
  profile: WardrobeProfile | null;
  categories: string[];
  onClose: () => void;
  onSaved: () => void;
}

export function ProfileFormModal({ visible, personId, personName, profile, categories, onClose, onSaved }: Props) {
  const [cats, setCats] = useState<string[]>([]);
  // Renames / moves made here, applied to the pieces on save (rename_wardrobe_category).
  const [renames, setRenames] = useState<[string, string][]>([]);
  const [editing, setEditing] = useState<{ from: string; value: string } | null>(null);
  const [notes, setNotes] = useState("");
  const [fitNotes, setFitNotes] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setCats(categoryTree(categories).flatMap((t) => [t.name, ...t.subs]));
    setRenames([]);
    setEditing(null);
    setNotes(profile?.styleNotes ?? "");
    setFitNotes(profile?.fitNotes ?? "");
    setPhotos((profile?.referenceImageKeys ?? []).filter((k): k is string => !!k));
    setCustom("");
  }, [visible, profile, categories]);

  const tree = categoryTree(cats);
  const add = (c: string) => setCats((p) => addCategory(p, c));
  function commitRename() {
    if (!editing) return;
    const plan = planCategoryRename(editing.from, editing.value);
    setEditing(null);
    if (!plan) return;
    if ("error" in plan) {
      Alert.alert(plan.error);
      return;
    }
    setCats((p) => applyCategoryRename(p, editing.from, plan.to));
    setRenames((r) => [...r, [editing.from, plan.to]]);
  }

  async function save() {
    setSaving(true);
    try {
      const client = getClient();
      // Pieces follow the renames. One made on a category added here (not
      // saved yet, nothing in it) needs nothing more than the list.
      let saved = categories.slice();
      let prof = profile;
      for (const [from, to] of renames) {
        if (!saved.some((c) => sameCategory(c, from))) continue;
        const r = await callOp("rename_wardrobe_category", { personId, from, to });
        if ("error" in r) throw new Error(r.error);
        saved = r.result.categories;
      }
      if (renames.length && !prof) {
        // The rename made the profile; update it rather than add a second one.
        const { data } = await client.models.homeWardrobeProfile.list({ filter: { personId: { eq: personId } } });
        prof = (data?.[0] as WardrobeProfile | undefined) ?? null;
      }
      const body = {
        personId,
        categories: cats,
        styleNotes: notes.trim() || null,
        referenceImageKeys: photos,
        fitNotes: fitNotes.trim() || null,
      };
      const r = prof
        ? await client.models.homeWardrobeProfile.update({ id: prof.id, ...body })
        : await client.models.homeWardrobeProfile.create(body);
      if (r.errors?.length) throw new Error(r.errors[0].message);
      onSaved();
      onClose();
    } catch (err: any) {
      Alert.alert("Save failed", err?.message ?? String(err));
    } finally {
      setSaving(false);
    }
  }

  const busy = saving || uploading;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={s.header}>
          <Pressable onPress={onClose} disabled={saving}>
            <Text style={s.cancel}>Cancel</Text>
          </Pressable>
          <Text style={s.headerTitle}>{personName}&apos;s closet settings</Text>
          <Pressable onPress={save} disabled={busy}>
            {saving ? <ActivityIndicator /> : <Text style={[s.save, busy && s.disabled]}>Save</Text>}
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
          <Text style={s.label}>Style brief</Text>
          <TextInput
            style={[s.input, s.multiline, { minHeight: 110 }]}
            value={notes}
            onChangeText={setNotes}
            multiline
            placeholder="Old-money British leaning. Earth tones, navy, grey, olive. No black on top."
            placeholderTextColor="#888"
            editable={!saving}
          />
          <Text style={s.hint}>
            What the outfit suggester and trip planner follow when picking clothes: palettes you like, rules, things to avoid. How things should fit in
            try-on previews goes in Fit preferences.
          </Text>

          <Text style={s.label}>Categories</Text>
          <View style={local.catList}>
            {tree.map((t) => (
              <View key={t.name} style={local.catList}>
                <CategoryRow
                  label={t.name}
                  editing={editing?.from === t.name ? editing.value : null}
                  onEdit={(value) => setEditing({ from: t.name, value })}
                  onCommit={commitRename}
                  onCancel={() => setEditing(null)}
                  onUp={() => setCats((p) => moveTopCategory(p, t.name, -1))}
                  onDown={() => setCats((p) => moveTopCategory(p, t.name, 1))}
                  onRemove={() => setCats((p) => removeCategory(p, t.name))}
                  onAddSub={() => setCustom(`${t.name}${CATEGORY_SEP}`)}
                />
                {t.subs.map((c) => (
                  <View key={c} style={{ paddingLeft: 20 }}>
                    <CategoryRow
                      label={categoryLeaf(c)}
                      editing={editing?.from === c ? editing.value : null}
                      onEdit={(value) => setEditing({ from: c, value })}
                      onCommit={commitRename}
                      onCancel={() => setEditing(null)}
                      onUp={() => setCats((p) => moveSubCategory(p, c, -1))}
                      onDown={() => setCats((p) => moveSubCategory(p, c, 1))}
                      onRemove={() => setCats((p) => removeCategory(p, c))}
                    />
                  </View>
                ))}
              </View>
            ))}
          </View>
          <View style={s.chipRow}>
            {CATEGORY_PRESETS.filter((p) => !cats.some((c) => c.toLowerCase() === p.toLowerCase())).map((p) => (
              <Pressable key={p} onPress={() => add(p)} style={s.chip}>
                <Text style={s.chipText}>+ {p}</Text>
              </Pressable>
            ))}
          </View>
          <View style={local.customRow}>
            <TextInput
              style={[s.input, { flex: 1 }]}
              value={custom}
              onChangeText={setCustom}
              placeholder="Custom, or Parent: Child for a sub-category"
              placeholderTextColor="#888"
              returnKeyType="done"
              onSubmitEditing={() => {
                add(custom);
                setCustom("");
              }}
            />
            <Pressable
              onPress={() => {
                add(custom);
                setCustom("");
              }}
              style={local.addBtn}
            >
              <Text style={{ color: ACCENT, fontWeight: "600" }}>Add</Text>
            </Pressable>
          </View>
          <Text style={s.hint}>
            Rename with the pencil; type &quot;Parent: Child&quot; there to move a category under another (&quot;Tops: Overshirts&quot;), and its pieces move
            with it when you save. Removing a category doesn&apos;t delete its pieces; they still show under their old category.
          </Text>

          <Text style={s.label}>Try-on reference photos</Text>
          <Text style={s.hint}>
            A well-lit full-body photo in a neutral pose; a side or face reference can follow. The first is the default. Photos are sent to OpenAI
            when a new preview is requested (on the web).
          </Text>
          <View style={local.refRow}>
            {photos.map((key, index) => (
              <View key={key} style={local.ref}>
                <Image source={{ uri: resizedImageUrl(key, 240) }} style={local.refImg} contentFit="cover" />
                {index === 0 ? (
                  <Text style={local.refDefault}>Default</Text>
                ) : (
                  <Pressable onPress={() => setPhotos((p) => [key, ...p.filter((k) => k !== key)])} hitSlop={4}>
                    <Text style={local.refAction}>Use as default</Text>
                  </Pressable>
                )}
                <Pressable onPress={() => setPhotos((p) => p.filter((k) => k !== key))} hitSlop={4}>
                  <Text style={[local.refAction, { color: "#c44" }]}>Remove</Text>
                </Pressable>
              </View>
            ))}
            {photos.length < 3 && (
              <Pressable
                onPress={() => choosePhotoSource((keys) => setPhotos((p) => [...p, ...keys].slice(0, 3)), setUploading, 3 - photos.length, true)}
                style={[local.refImg, local.refAdd]}
                disabled={busy}
              >
                {uploading ? <ActivityIndicator /> : <Ionicons name="camera-outline" size={24} color={ACCENT} />}
              </Pressable>
            )}
          </View>

          <Text style={s.label}>Fit preferences</Text>
          <TextInput
            style={[s.input, s.multiline]}
            value={fitNotes}
            onChangeText={setFitNotes}
            multiline
            maxLength={2000}
            placeholder="Relaxed trousers; shirts usually tucked in…"
            placeholderTextColor="#888"
            editable={!saving}
          />
          <Text style={s.hint}>
            Only for try-on previews: how clothes should sit on you in the generated image. The suggester doesn&apos;t read this; put what to pick or
            avoid in the style brief.
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function CategoryRow({
  label,
  editing,
  onEdit,
  onCommit,
  onCancel,
  onUp,
  onDown,
  onRemove,
  onAddSub,
}: {
  label: string;
  editing: string | null;
  onEdit: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  onUp: () => void;
  onDown: () => void;
  onRemove: () => void;
  onAddSub?: () => void;
}) {
  if (editing !== null) {
    return (
      <View style={local.catRow}>
        <TextInput
          style={[local.catName, local.catInput]}
          value={editing}
          onChangeText={onEdit}
          autoFocus
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={onCommit}
        />
        <Pressable onPress={onCommit} hitSlop={6} style={local.catBtn}>
          <Text style={{ color: ACCENT, fontWeight: "600" }}>Rename</Text>
        </Pressable>
        <Pressable onPress={onCancel} hitSlop={6} style={local.catBtn}>
          <Ionicons name="close" size={16} color="#777" />
        </Pressable>
      </View>
    );
  }
  return (
    <View style={local.catRow}>
      <Text style={local.catName}>{label}</Text>
      {onAddSub && (
        <Pressable onPress={onAddSub} hitSlop={6} style={local.catBtn}>
          <Text style={{ color: ACCENT, fontSize: 13 }}>+ Sub</Text>
        </Pressable>
      )}
      <Pressable onPress={() => onEdit(label)} hitSlop={6} style={local.catBtn} accessibilityLabel={`Rename ${label}`}>
        <Ionicons name="pencil" size={15} color="#777" />
      </Pressable>
      <Pressable onPress={onUp} hitSlop={6} style={local.catBtn} accessibilityLabel="Move up">
        <Ionicons name="arrow-up" size={16} color="#777" />
      </Pressable>
      <Pressable onPress={onDown} hitSlop={6} style={local.catBtn} accessibilityLabel="Move down">
        <Ionicons name="arrow-down" size={16} color="#777" />
      </Pressable>
      <Pressable onPress={onRemove} hitSlop={6} style={local.catBtn} accessibilityLabel={`Remove ${label}`}>
        <Ionicons name="close" size={16} color="#c44" />
      </Pressable>
    </View>
  );
}

const s = formStyles;

const local = StyleSheet.create({
  catList: { gap: 4 },
  catRow: { flexDirection: "row", alignItems: "center", backgroundColor: "#fff", borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, gap: 6 },
  catName: { flex: 1, fontSize: 15, color: "#222" },
  catBtn: { padding: 4 },
  catInput: { paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#ccc" },
  customRow: { flexDirection: "row", gap: 8, alignItems: "center" },
  addBtn: { paddingHorizontal: 14, paddingVertical: 10, backgroundColor: "#fff", borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: "#ccc" },
  refRow: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 6 },
  ref: { width: 96, gap: 2 },
  refImg: { width: 96, height: 128, borderRadius: 8, backgroundColor: "#eee" },
  refAdd: { alignItems: "center", justifyContent: "center", borderWidth: 1, borderStyle: "dashed", borderColor: "#ccc", backgroundColor: "#fff" },
  refDefault: { fontSize: 12, color: ACCENT, fontWeight: "600" },
  refAction: { fontSize: 12, color: ACCENT },
});
