"use client";

// Create / edit a note in a dialog, for the notes panels on a task / event /
// trip / visit / provider (NotesSection). The /notes page edits in place
// with the same NoteEditor instead. Takes `parentType` + `parentId` for
// create mode, or `editing` for edit mode; with neither, the note is
// standalone.

import React from "react";
import { Modal, ModalContent, ModalHeader, ModalBody } from "@heroui/modal";

import { NoteEditor, type NoteParentType } from "@/components/note-editor";
import type { Schema } from "@/amplify/data/resource";

export type { NoteParentType };

type Note = Schema["homeNote"]["type"];

interface NoteModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** Required when creating a new note. Ignored when editing. */
  parentType?: NoteParentType;
  parentId?: string;
  /** Existing note when editing; null/undefined means create. */
  editing?: Note | null;
  /** Fired after a successful create/update; parent refreshes its list. */
  onSaved?: (noteId: string) => void;
}

export function NoteModal({ isOpen, onOpenChange, parentType, parentId, editing, onSaved }: NoteModalProps) {
  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="3xl" scrollBehavior="inside">
      <ModalContent>
        {(onClose) => (
          <>
            <ModalHeader>{editing ? "Edit artifact" : "New artifact"}</ModalHeader>
            <ModalBody className="pb-4">
              {/* Keyed so each open starts from the note as saved. */}
              <NoteEditor
                key={editing?.id ?? "new"}
                editing={editing}
                parentType={parentType}
                parentId={parentId}
                onCancel={onClose}
                onSaved={(id) => {
                  onClose();
                  onSaved?.(id);
                }}
              />
            </ModalBody>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
