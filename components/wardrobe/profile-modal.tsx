// Per-person closet settings: which categories show (and in what order)
// and the style brief the outfit suggester follows.

import React, { useEffect, useState } from "react";
import { generateClient } from "aws-amplify/data";
import { addToast } from "@heroui/react";
import { Button } from "@heroui/button";
import { Input, Textarea } from "@heroui/input";
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter } from "@heroui/modal";
import { FaArrowDown, FaArrowUp, FaPen, FaPlus, FaTimes } from "react-icons/fa";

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
} from "@/lib/wardrobe";
import { callOp } from "@/lib/ops-client";
import type { Schema } from "@/amplify/data/resource";
import { SHEET_MODAL_CLASSES, uploadWardrobePhotos, type WardrobeProfile } from "./shared";
import { photoUrl } from "@/lib/image-loader";
import { wardrobeTryOnAvailable, wardrobeTryOnSetupMessage } from "@/lib/wardrobe-capabilities";

const client = generateClient<Schema>({ authMode: "userPool" });

export function ProfileModal({
  isOpen,
  onClose,
  personId,
  personName,
  profile,
  categories,
  onSaved,
}: {
  isOpen: boolean;
  onClose: () => void;
  personId: string;
  personName: string;
  profile: WardrobeProfile | null;
  categories: string[];
  onSaved: () => void;
}) {
  const [cats, setCats] = useState<string[]>([]);
  // Renames / moves made here, applied to the pieces on save (rename_wardrobe_category).
  const [renames, setRenames] = useState<[string, string][]>([]);
  const [editing, setEditing] = useState<{ from: string; value: string } | null>(null);
  const [notes, setNotes] = useState("");
  const [custom, setCustom] = useState("");
  const [saving, setSaving] = useState(false);
  const [photos, setPhotos] = useState<string[]>([]);
  const [fitNotes, setFitNotes] = useState("");
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setCats(categoryTree(categories).flatMap((t) => [t.name, ...t.subs]));
    setRenames([]);
    setEditing(null);
    setNotes(profile?.styleNotes ?? "");
    setPhotos((profile?.referenceImageKeys ?? []).filter((key): key is string => !!key));
    setFitNotes(profile?.fitNotes ?? "");
    setCustom("");
  }, [isOpen, profile, categories]);

  const tree = categoryTree(cats);
  const add = (c: string) => setCats((p) => addCategory(p, c));
  function commitRename() {
    if (!editing) return;
    const plan = planCategoryRename(editing.from, editing.value);
    setEditing(null);
    if (!plan) return;
    if ("error" in plan) {
      addToast({ title: plan.error, color: "warning" });
      return;
    }
    setCats((p) => applyCategoryRename(p, editing.from, plan.to));
    setRenames((r) => [...r, [editing.from, plan.to]]);
  }

  async function save() {
    setSaving(true);
    try {
      // Pieces follow the renames. One made on a category added here (not
      // saved yet, nothing in it) needs nothing more than the list.
      let saved = categories.slice();
      let prof = profile;
      for (const [from, to] of renames) {
        if (!saved.some((c) => sameCategory(c, from))) continue;
        const r = await callOp(client, "rename_wardrobe_category", { personId, from, to });
        if ("error" in r) throw new Error(r.error);
        saved = r.result.categories;
      }
      if (renames.length && !prof) {
        // The rename made the profile; update it rather than add a second one.
        const { data } = await client.models.homeWardrobeProfile.list({ filter: { personId: { eq: personId } } });
        prof = (data?.[0] as WardrobeProfile | undefined) ?? null;
      }
      const body = { personId, categories: cats, styleNotes: notes.trim() || null, ...(wardrobeTryOnAvailable ? { referenceImageKeys: photos, fitNotes: fitNotes.trim() || null } : {}) };
      const r = prof
        ? await client.models.homeWardrobeProfile.update({ id: prof.id, ...body })
        : await client.models.homeWardrobeProfile.create(body);
      if (r.errors?.length) throw new Error(r.errors[0].message);
      onSaved();
      onClose();
    } catch (err: any) {
      addToast({ title: "Save failed", description: err?.message ?? String(err), color: "danger" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="2xl" scrollBehavior="inside" classNames={SHEET_MODAL_CLASSES}>
      <ModalContent>
        <ModalHeader>{personName}&apos;s closet settings</ModalHeader>
        <ModalBody className="gap-4">
          {!wardrobeTryOnAvailable && <p role="status" className="text-sm text-default-500">{wardrobeTryOnSetupMessage}</p>}
          {wardrobeTryOnAvailable && <section className="flex flex-col gap-3">
            <div>
              <p className="font-medium">Try-on reference photos</p>
              <p className="text-sm text-default-500">Add a well-lit full-body photo in a neutral pose. You can add a side or face reference too. The first photo is the default. Photos are sent to OpenAI when you request a new preview.</p>
            </div>
            <div className="flex flex-wrap gap-3">
              {photos.map((key, index) => (
                <div key={key} className="w-24 flex flex-col gap-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={photoUrl(key, 240)} alt={`Reference ${index + 1}`} className="w-24 h-32 object-cover rounded-lg" />
                  {index === 0 ? <span className="text-xs text-primary">Default photo</span> : <Button size="sm" variant="light" onPress={() => setPhotos(p => [key, ...p.filter(k => k !== key)])}>Use as default</Button>}
                  <Button size="sm" variant="light" color="danger" onPress={() => setPhotos(p => p.filter(k => k !== key))}>Remove</Button>
                </div>
              ))}
            </div>
            {photos.length < 3 && <label className="text-sm">
              {uploading ? "Uploading…" : "Add reference photos (up to 3, JPEG/PNG/WebP, 10 MB each)"}
              <input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={uploading || saving} className="block mt-2" onChange={async e => {
                const files = Array.from(e.target.files ?? []).slice(0, 3 - photos.length);
                e.target.value = "";
                if (files.some(f => !["image/jpeg", "image/png", "image/webp"].includes(f.type) || f.size > 10 * 1024 * 1024)) {
                  addToast({ title: "Use JPEG, PNG or WebP photos under 10 MB", color: "warning" }); return;
                }
                setUploading(true);
                try { const keys = await uploadWardrobePhotos(files); setPhotos(p => [...p, ...keys].slice(0, 3)); }
                finally { setUploading(false); }
              }} />
            </label>}
            <Textarea label="Fit preferences" description="Only for try-on previews: how clothes should sit on you in the generated image. The outfit suggester doesn't read this; put what to pick or avoid in the style brief." placeholder="Relaxed trousers; shirts usually tucked in…" value={fitNotes} onValueChange={setFitNotes} maxLength={2000} minRows={2} />
          </section>}
          <div>
            <p className="text-sm font-medium mb-2">Categories</p>
            <div className="flex flex-col gap-1">
              {tree.map((t) => (
                <div key={t.name} className="flex flex-col gap-1">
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
                    <div key={c} className="pl-6">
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
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5 mt-3">
              {CATEGORY_PRESETS.filter((p) => !cats.some((c) => c.toLowerCase() === p.toLowerCase())).map((p) => (
                <button key={p} type="button" onClick={() => add(p)} className="px-2.5 py-0.5 rounded-full text-xs bg-default-100 text-default-600 hover:bg-primary-100">
                  + {p}
                </button>
              ))}
            </div>
            <div className="flex gap-2 mt-2">
              <Input size="sm" placeholder="Custom category, or Parent: Child for a sub-category" value={custom} onValueChange={setCustom} onKeyDown={(e) => { if (e.key === "Enter") { add(custom); setCustom(""); } }} />
              <Button size="sm" variant="flat" onPress={() => { add(custom); setCustom(""); }}>
                Add
              </Button>
            </div>
            <p className="text-xs text-default-400 mt-2">
              Rename with the pencil; type &quot;Parent: Child&quot; there to move a category under another (&quot;Tops: Overshirts&quot;), and its pieces move with it when you save. Removing a category doesn&apos;t delete its pieces; they still show under their old category.
            </p>
          </div>
          <Textarea
            label="Style brief"
            description="What the outfit suggester and trip planner follow when picking clothes: palettes you like, rules, things to avoid. (How things should fit in try-on previews goes in Fit preferences.)"
            placeholder="Old-money British leaning. Earth tones, navy, grey, olive. No black on top. Sneakers OK at the office."
            value={notes}
            onValueChange={setNotes}
            minRows={4}
          />
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>
            Cancel
          </Button>
          <Button color="primary" onPress={save} isLoading={saving} isDisabled={uploading}>
            Save
          </Button>
        </ModalFooter>
      </ModalContent>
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
      <div className="flex items-center gap-2 px-2 py-1 rounded-md bg-default-100">
        <Input
          size="sm"
          autoFocus
          aria-label={`Rename ${label}`}
          value={editing}
          onValueChange={onEdit}
          onKeyDown={(e) => {
            if (e.key === "Enter") onCommit();
            if (e.key === "Escape") onCancel();
          }}
        />
        <Button size="sm" color="primary" variant="flat" onPress={onCommit}>
          Rename
        </Button>
        <Button size="sm" variant="light" onPress={onCancel}>
          Cancel
        </Button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1 px-2 py-1 rounded-md bg-default-100">
      <span className="flex-1 text-sm">{label}</span>
      {onAddSub && (
        <Button size="sm" variant="light" startContent={<FaPlus size={9} />} onPress={onAddSub}>
          Sub
        </Button>
      )}
      <Button isIconOnly size="sm" variant="light" aria-label={`Rename ${label}`} onPress={() => onEdit(label)}>
        <FaPen size={10} />
      </Button>
      <Button isIconOnly size="sm" variant="light" aria-label="Move up" onPress={onUp}>
        <FaArrowUp size={10} />
      </Button>
      <Button isIconOnly size="sm" variant="light" aria-label="Move down" onPress={onDown}>
        <FaArrowDown size={10} />
      </Button>
      <Button isIconOnly size="sm" variant="light" color="danger" aria-label={`Remove ${label}`} onPress={onRemove}>
        <FaTimes size={10} />
      </Button>
    </div>
  );
}
