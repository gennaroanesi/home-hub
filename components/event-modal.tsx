"use client";

// Create / edit modal for a calendar event. Used by the Calendar page and
// the home dashboard. Form state lives here and is reset from `event`
// each time the modal opens (null = create, starting now for an hour).
// Feed-imported events render read-only.

import React, { useEffect, useState } from "react";
import { generateClient } from "aws-amplify/data";
import dayjs from "dayjs";
import { Button } from "@heroui/button";
import { Input, Textarea } from "@heroui/input";
import { Checkbox } from "@heroui/checkbox";
import { Chip } from "@heroui/chip";
import { Select, SelectItem } from "@heroui/select";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
} from "@heroui/modal";
import { FaTrash } from "react-icons/fa";

import { CityAutocomplete } from "@/components/city-autocomplete";
import { PeoplePicker } from "@/components/people-picker";
import { ChecklistPanel } from "@/components/checklist-panel";
import { AttachmentSection } from "@/components/attachment-section";
import { RemindersSection } from "@/components/reminders-section";
import { NotesSection } from "@/components/notes-section";
import { buildReminderDefaultsForEvent } from "@/lib/reminder-defaults";
import { callOp } from "@/lib/ops-client";
import { APP_ONLY, eventEditable, isTwoWayFeed, newEventsFeedFor, writableFeeds } from "@/lib/calendar-feeds";
import type { Schema } from "@/amplify/data/resource";
import { SearchSelect } from "@/components/search-select";
import { ShareLinkButton } from "@/components/share-link";

const client = generateClient<Schema>({ authMode: "userPool" });

type Person = Schema["homePerson"]["type"];
type Trip = Schema["homeTrip"]["type"];
type Event = Schema["homeCalendarEvent"]["type"];
type Feed = Schema["homeCalendarFeed"]["type"];

interface EventModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  event: Event | null;
  people: Person[];
  trips: Trip[];
  // Only used to label imported events with their feed.
  feeds?: Feed[];
  // Fired after a create, save or delete so the caller can reload.
  onSaved: () => void;
  // Prefill for a new event (event null), e.g. the day and person the
  // week planner's "+" was pressed on. startAt as YYYY-MM-DDTHH:mm.
  defaults?: { startAt?: string; isAllDay?: boolean; assignedPersonIds?: string[] };
}

export function EventModal({
  isOpen,
  onOpenChange,
  event,
  people,
  trips,
  feeds = [],
  onSaved,
  defaults,
}: EventModalProps) {
  // Event form (used for both create and edit)
  const [eventForm, setEventForm] = useState({
    id: "" as string, // empty = new
    title: "",
    description: "",
    startAt: "",
    endAt: "",
    isAllDay: false,
    location: "",
    locationLat: null as number | null,
    locationLon: null as number | null,
    locationCountry: "",
    assignedPersonIds: [] as string[],
    tripId: "",
    recurrence: "",
    feedId: "" as string, // non-empty = imported; form is read-only
    // An app event: the two-way calendar picked for it, or APP_ONLY; "" = not
    // picked, so it follows who the event is for (newEventsFeedFor).
    pushToFeedId: "" as string,
  });

  useEffect(() => {
    if (!isOpen) return;
    if (!event) {
      const start = defaults?.startAt ? dayjs(defaults.startAt) : dayjs();
      setEventForm({
        id: "",
        title: "",
        description: "",
        startAt: start.format("YYYY-MM-DDTHH:mm"),
        endAt: start.add(1, "hour").format("YYYY-MM-DDTHH:mm"),
        isAllDay: defaults?.isAllDay ?? false,
        location: "",
        locationLat: null,
        locationLon: null,
        locationCountry: "",
        assignedPersonIds: defaults?.assignedPersonIds ?? [],
        tripId: "",
        recurrence: "",
        feedId: "",
        pushToFeedId: "",
      });
      return;
    }
    const loc = (event.location ?? {}) as any;
    setEventForm({
      id: event.id,
      title: event.title,
      description: event.description ?? "",
      startAt: dayjs(event.startAt).format("YYYY-MM-DDTHH:mm"),
      endAt: event.endAt ? dayjs(event.endAt).format("YYYY-MM-DDTHH:mm") : "",
      isAllDay: event.isAllDay ?? false,
      location: loc.city ?? "",
      locationLat: loc.latitude ?? null,
      locationLon: loc.longitude ?? null,
      locationCountry: loc.country ?? "",
      assignedPersonIds: (event.assignedPersonIds ?? []).filter((id): id is string => !!id),
      tripId: event.tripId ?? "",
      recurrence: event.recurrence ?? "",
      feedId: event.feedId ?? "",
      pushToFeedId: (event as any).pushToFeedId || "",
    });
    // defaults only matter when the modal opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, event]);

  // The calendar an app event is sent to: the one picked, else the default
  // for the people it's for (the baby's go to the Baby calendar).
  const pushTarget = eventForm.pushToFeedId || newEventsFeedFor(eventForm.assignedPersonIds, feeds)?.id || APP_ONLY;

  // Core save — creates or updates the event and returns its id.
  // Used both by the Save/Create button (saveEvent) and by the
  // RemindersSection's onBeforeAdd, which wants the id without
  // closing the modal.
  async function saveEventDraft(): Promise<string | null> {
    if (!eventForm.title.trim() || !eventForm.startAt) {
      alert("Title and start date are required.");
      return null;
    }
    const startDate = new Date(eventForm.startAt);
    if (isNaN(startDate.getTime())) {
      alert("Start date is invalid.");
      return null;
    }
    let endDate: Date | null = null;
    if (eventForm.endAt) {
      endDate = new Date(eventForm.endAt);
      if (isNaN(endDate.getTime())) {
        alert("End date is invalid.");
        return null;
      }
      if (endDate.getTime() < startDate.getTime()) {
        alert("End must be after start.");
        return null;
      }
    }
    const location =
      eventForm.location || eventForm.locationLat !== null
        ? {
            city: eventForm.location || null,
            country: eventForm.locationCountry || null,
            latitude: eventForm.locationLat,
            longitude: eventForm.locationLon,
          }
        : null;
    const payload = {
      title: eventForm.title,
      description: eventForm.description || null,
      startAt: startDate.toISOString(),
      endAt: endDate ? endDate.toISOString() : null,
      isAllDay: eventForm.isAllDay,
      location,
      assignedPersonIds: eventForm.assignedPersonIds,
      tripId: eventForm.tripId || null,
      recurrence: eventForm.recurrence || null,
      // Only an app event picks its calendar; a feed's event stays in its own.
      // Opened without the calendars (feeds not passed), it leaves the pick
      // alone: a new event then takes the default for its people on the server.
      ...(eventForm.feedId || !writableFeeds(feeds).length ? {} : { pushToFeedId: pushTarget }),
    };
    try {
      const result = eventForm.id
        ? await callOp(client, "update_event", { eventId: eventForm.id, ...payload })
        : await callOp(client, "create_event", payload);
      if ("error" in result) {
        alert(`Failed to save: ${result.error}`);
        return null;
      }
      const savedId = result.result.event.id;
      if (savedId && !eventForm.id) {
        // Promote the form from create to edit mode so the reminders
        // section (and any follow-up saves) operate on the new row.
        setEventForm((f) => ({ ...f, id: savedId }));
      }
      return savedId;
    } catch (err) {
      console.error("Save event threw:", err);
      alert(`Failed to save event: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  async function saveEvent(onClose: () => void) {
    const id = await saveEventDraft();
    if (!id) return;
    onClose();
    onSaved();
  }

  // An event from a read-only calendar: only its name can change here, and
  // that renames the meeting for all its occurrences (update_event).
  const originalTitle = (event?.title ?? "") as string;
  async function renameImported(onClose: () => void) {
    const res = await callOp(client, "update_event", { eventId: eventForm.id, title: eventForm.title.trim() });
    if ("error" in res) {
      alert(`Couldn't rename it: ${res.error}`);
      return;
    }
    onClose();
    onSaved();
  }

  async function deleteEventById(id: string) {
    if (!confirm("Delete this event?")) return;
    const res = await callOp(client, "delete_event", { eventId: id });
    if ("error" in res) {
      alert(`Failed to delete event: ${res.error}`);
      return;
    }
    onOpenChange(false);
    onSaved();
  }

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="lg">
      <ModalContent>
        {(onClose) => {
          // Events from a read-only feed (an ICS subscription) can't be
          // edited: the next sync would undo it, so inputs are disabled and
          // Save/Delete hidden. Reminders stay available (they're local).
          // A two-way feed's events (the iCloud family calendar) edit like
          // native ones and the change is written back to the calendar.
          const importedFeed = eventForm.feedId
            ? feeds.find((f) => f.id === eventForm.feedId)
            : null;
          const readOnly = !eventEditable({ feedId: eventForm.feedId || null }, feeds);
          const sharedFeed = importedFeed && isTwoWayFeed(importedFeed) ? importedFeed : null;
          // An app event can be sent to any two-way calendar, or stay here.
          const targets = eventForm.feedId ? [] : writableFeeds(feeds);
          return (
          <>
            <ModalHeader className="flex items-center gap-2">
              <span>{eventForm.id ? "Edit Event" : "New Event"}</span>
              {eventForm.id && <ShareLinkButton path={`/calendar?event=${eventForm.id}`} title={eventForm.title || "Event"} />}
              {importedFeed && (
                <Chip
                  size="sm"
                  variant="flat"
                  startContent={
                    <span
                      className="inline-block w-2 h-2 rounded-sm ml-1"
                      style={{ backgroundColor: importedFeed.color ?? "#8B5CF6" }}
                    />
                  }
                >
                  {importedFeed.name}
                </Chip>
              )}
            </ModalHeader>
            <ModalBody>
              {readOnly && (
                <div className="text-xs text-default-500 bg-default-50 border border-default-200 rounded-md px-3 py-2">
                  {importedFeed?.name ?? "This calendar"} is read-only: the app can&apos;t change its
                  times or details. A new name is kept here only (for all of that meeting&apos;s
                  occurrences) and never sent to the calendar. You can also attach reminders below.
                </div>
              )}
              {sharedFeed && (
                <div className="text-xs text-default-500">Changes are saved to {sharedFeed.name} too.</div>
              )}
              {targets.length > 0 && (
                <Select
                  label="Calendar"
                  size="sm"
                  disallowEmptySelection
                  selectedKeys={[pushTarget]}
                  onChange={(e) => e.target.value && setEventForm((f) => ({ ...f, pushToFeedId: e.target.value }))}
                  description={
                    (eventForm.pushToFeedId ? "" : "Follows who it's for until you pick one. ") +
                    (pushTarget !== APP_ONLY ? "Also added to that calendar, and kept in step with it." : "Stays in Home Hub only.")
                  }
                >
                  {[...targets.map((f) => <SelectItem key={f.id}>{f.name}</SelectItem>), <SelectItem key={APP_ONLY}>Only in Home Hub</SelectItem>]}
                </Select>
              )}
              <Input
                label="Title"
                value={eventForm.title}
                onValueChange={(v) => setEventForm((f) => ({ ...f, title: v }))}
                isRequired={!readOnly}
                description={readOnly ? "Renames this meeting here, all its occurrences. Empty brings back the calendar's name." : undefined}
              />
              <Textarea
                label="Description"
                value={eventForm.description}
                onValueChange={(v) => setEventForm((f) => ({ ...f, description: v }))}
                minRows={2}
                isReadOnly={readOnly}
              />
              <div className="flex gap-2">
                <Input
                  label="Start"
                  type={eventForm.isAllDay ? "date" : "datetime-local"}
                  value={eventForm.isAllDay ? eventForm.startAt.slice(0, 10) : eventForm.startAt}
                  isReadOnly={readOnly}
                  onValueChange={(v) =>
                    setEventForm((f) => {
                      if (!v) return { ...f, startAt: v };
                      // Auto-adjust end: maintain existing duration if valid, else default to +1h
                      const newStart = dayjs(v);
                      if (!newStart.isValid()) return { ...f, startAt: v };
                      let newEnd = f.endAt;
                      if (f.isAllDay) {
                        // For all-day, keep end >= start
                        if (!f.endAt || dayjs(f.endAt).isBefore(newStart, "day")) {
                          newEnd = newStart.format("YYYY-MM-DDTHH:mm");
                        }
                      } else {
                        const prevStart = dayjs(f.startAt);
                        const prevEnd = dayjs(f.endAt);
                        if (f.startAt && f.endAt && prevStart.isValid() && prevEnd.isValid() && prevEnd.isAfter(prevStart)) {
                          const durationMs = prevEnd.diff(prevStart);
                          newEnd = newStart.add(durationMs, "ms").format("YYYY-MM-DDTHH:mm");
                        } else {
                          newEnd = newStart.add(1, "hour").format("YYYY-MM-DDTHH:mm");
                        }
                      }
                      return { ...f, startAt: v, endAt: newEnd };
                    })
                  }
                />
                <Input
                  label="End"
                  type={eventForm.isAllDay ? "date" : "datetime-local"}
                  value={eventForm.isAllDay ? eventForm.endAt.slice(0, 10) : eventForm.endAt}
                  onValueChange={(v) => setEventForm((f) => ({ ...f, endAt: v }))}
                  isReadOnly={readOnly}
                />
              </div>
              <Checkbox
                isSelected={eventForm.isAllDay}
                onValueChange={(v) => setEventForm((f) => ({ ...f, isAllDay: v }))}
                isDisabled={readOnly}
              >
                All day
              </Checkbox>
              {readOnly ? (
                <Input
                  label="Location"
                  value={eventForm.location}
                  isReadOnly
                />
              ) : (
                <CityAutocomplete
                  label="Location"
                  value={eventForm.location}
                  onValueChange={(v) => setEventForm((f) => ({ ...f, location: v }))}
                  onSelect={(r) =>
                    setEventForm((f) => ({
                      ...f,
                      locationLat: r.latitude,
                      locationLon: r.longitude,
                      locationCountry: r.country,
                    }))
                  }
                />
              )}
              <PeoplePicker
                label="Assigned to"
                people={people}
                selectedIds={eventForm.assignedPersonIds}
                onChange={(ids) => setEventForm((f) => ({ ...f, assignedPersonIds: ids }))}
                placeholder="Household"
                description="Leave empty for household"
                isDisabled={readOnly}
              />
              <SearchSelect
                label="Linked trip (optional)"
                placeholder="None"
                value={eventForm.tripId ?? ""}
                onChange={(v) => setEventForm((f) => ({ ...f, tripId: v }))}
                isDisabled={readOnly}
                options={trips.map((t) => ({ key: t.id, label: t.name }))}
              />
              {eventForm.id && (
                <ChecklistPanel entityType="EVENT" entityId={eventForm.id} />
              )}
              {eventForm.id && (
                <div className="mt-2">
                  <p className="text-xs font-semibold text-default-500 uppercase tracking-wide mb-1.5">
                    Attachments
                  </p>
                  <AttachmentSection
                    parentType="EVENT"
                    parentId={eventForm.id}
                  />
                </div>
              )}
              <div className="mt-2">
                <RemindersSection
                  parentType="EVENT"
                  parentId={eventForm.id}
                  people={people}
                  defaults={buildReminderDefaultsForEvent({
                    title: eventForm.title,
                    startAt: eventForm.startAt,
                    assignedPersonIds: eventForm.assignedPersonIds,
                  })}
                  onBeforeAdd={eventForm.id ? undefined : saveEventDraft}
                />
              </div>
              <div className="mt-2">
                <NotesSection
                  parentType="EVENT"
                  parentId={eventForm.id}
                  onBeforeAdd={eventForm.id ? undefined : saveEventDraft}
                />
              </div>
            </ModalBody>
            <ModalFooter>
              {eventForm.id && !readOnly && (
                <Button
                  color="danger"
                  variant="light"
                  startContent={<FaTrash size={12} />}
                  onPress={() => deleteEventById(eventForm.id)}
                >
                  Delete
                </Button>
              )}
              <Button variant="light" onPress={onClose}>
                {readOnly ? "Close" : "Cancel"}
              </Button>
              {!readOnly && (
                <Button color="primary" onPress={() => saveEvent(onClose)}>
                  {eventForm.id ? "Save" : "Create"}
                </Button>
              )}
              {readOnly && eventForm.id && eventForm.title.trim() !== originalTitle && (
                <Button color="primary" onPress={() => renameImported(onClose)}>
                  Rename
                </Button>
              )}
            </ModalFooter>
          </>
          );
        }}
      </ModalContent>
    </Modal>
  );
}
