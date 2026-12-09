// Edit several closet pieces at once (the closet's "Select" → Edit): each
// field left on "Leave as is" / empty stays as it is on every piece
// (lib/wardrobe-bulk.ts, update_wardrobe_items).

import React, { useEffect, useState } from "react";
import { Button } from "@heroui/button";
import { Input } from "@heroui/input";
import { Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "@heroui/modal";

import { FORMALITIES, FORMALITY_LABELS, SEASONS, SEASON_LABELS, WARDROBE_STATUSES, WARDROBE_STATUS_LABELS, categoryLeaf } from "@/lib/wardrobe";
import { BULK_TEXT_FIELDS, BULK_TEXT_LABELS, EMPTY_BULK_DRAFT, bulkChanges, type BulkChanges, type BulkEditDraft } from "@/lib/wardrobe-bulk";
import { SHEET_MODAL_CLASSES } from "./shared";

const selectClass = "h-10 w-full rounded-lg border border-default-300 bg-content1 px-2 text-sm";

export function BulkEditModal({
  isOpen,
  count,
  tree,
  saving,
  onClose,
  onApply,
}: {
  isOpen: boolean;
  count: number;
  tree: { name: string; subs: string[] }[];
  saving: boolean;
  onClose: () => void;
  onApply: (changes: BulkChanges) => void;
}) {
  const [d, setD] = useState<BulkEditDraft>(EMPTY_BULK_DRAFT);
  useEffect(() => {
    if (isOpen) setD(EMPTY_BULK_DRAFT);
  }, [isOpen]);
  const changes = bulkChanges(d);
  const nothing = !Object.keys(changes).length;

  const field = (label: string, el: React.ReactNode) => (
    <label className="flex flex-col gap-1 text-xs text-default-500">
      {label}
      {el}
    </label>
  );

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg" scrollBehavior="inside" classNames={SHEET_MODAL_CLASSES}>
      <ModalContent>
        <ModalHeader>
          Edit {count} piece{count === 1 ? "" : "s"}
        </ModalHeader>
        <ModalBody className="gap-3">
          <p className="text-xs text-default-500">Only what you set changes; everything left as is stays as it is on each piece.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {field(
              "Category",
              <select aria-label="Category" value={d.category} onChange={(e) => setD({ ...d, category: e.target.value })} className={selectClass}>
                <option value="">Leave as is</option>
                {tree.map((t) => (
                  <optgroup key={t.name} label={t.name}>
                    <option value={t.name}>{t.name}</option>
                    {t.subs.map((c) => (
                      <option key={c} value={c}>
                        {t.name} › {categoryLeaf(c)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>,
            )}
            {field(
              "Status",
              <select aria-label="Status" value={d.status} onChange={(e) => setD({ ...d, status: e.target.value as BulkEditDraft["status"] })} className={selectClass}>
                <option value="">Leave as is</option>
                {WARDROBE_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {WARDROBE_STATUS_LABELS[s]}
                  </option>
                ))}
              </select>,
            )}
            {field(
              "Season",
              <select aria-label="Season" value={d.season} onChange={(e) => setD({ ...d, season: e.target.value as BulkEditDraft["season"] })} className={selectClass}>
                <option value="">Leave as is</option>
                {SEASONS.map((s) => (
                  <option key={s} value={s}>
                    {SEASON_LABELS[s]}
                  </option>
                ))}
              </select>,
            )}
            {field(
              "Formality",
              <select aria-label="Formality" value={d.formality} onChange={(e) => setD({ ...d, formality: e.target.value as BulkEditDraft["formality"] })} className={selectClass}>
                <option value="">Leave as is</option>
                {FORMALITIES.map((s) => (
                  <option key={s} value={s}>
                    {FORMALITY_LABELS[s]}
                  </option>
                ))}
                <option value="NONE">None (clear it)</option>
              </select>,
            )}
            {BULK_TEXT_FIELDS.map((k) => (
              <Input
                key={k}
                size="sm"
                label={BULK_TEXT_LABELS[k]}
                placeholder="Leave as is"
                value={d.text[k] ?? ""}
                onValueChange={(v) => setD({ ...d, text: { ...d.text, [k]: v } })}
              />
            ))}
          </div>
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>
            Cancel
          </Button>
          <Button color="primary" onPress={() => onApply(changes)} isLoading={saving} isDisabled={nothing}>
            Apply to {count}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
