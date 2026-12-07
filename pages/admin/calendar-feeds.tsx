"use client";

import React, { useState, useEffect, useCallback } from "react";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { useRouter } from "next/router";
import { Button } from "@heroui/button";
import { Input } from "@heroui/input";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { Chip } from "@heroui/chip";
import { Switch } from "@heroui/switch";
import { Checkbox, CheckboxGroup } from "@heroui/checkbox";
import { Radio, RadioGroup } from "@heroui/radio";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  useDisclosure,
} from "@heroui/modal";
import { addToast } from "@heroui/react";
import { FaArrowLeft, FaPlus, FaTrash, FaPen, FaSyncAlt, FaCalendarAlt } from "react-icons/fa";

import DefaultLayout from "@/layouts/default";
import { ICloudConnectModal } from "@/components/icloud-connect-modal";
import { listAllPages } from "@/lib/list-all";
import { householdMembers } from "@/lib/household";
import {
  FEED_USES,
  FEED_USE_LABELS,
  canLinkToICloud,
  describeFeedSync,
  feedOwnerFields,
  feedOwnerLabel,
  feedOwnerValue,
  feedUsesOf,
  isTwoWayFeed,
  otherWriteNewFeeds,
} from "@/lib/calendar-feeds";
import type { Schema } from "@/amplify/data/resource";
import { loginHref } from "@/lib/login-redirect";

const client = generateClient<Schema>({ authMode: "userPool" });

type Feed = Schema["homeCalendarFeed"]["type"];
type Person = Schema["homePerson"]["type"];

const DEFAULT_COLOR = "#8B5CF6";

export default function CalendarFeedsPage() {
  const router = useRouter();
  const [feeds, setFeeds] = useState<Feed[]>([]);
  const [loading, setLoading] = useState(true);
  const modal = useDisclosure();
  const [editing, setEditing] = useState<Feed | null>(null);

  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [owner, setOwner] = useState("ASK");
  const [uses, setUses] = useState<string[]>([...FEED_USES]);
  // Two-way feeds: whose new app events go here when no calendar is picked.
  const [newFor, setNewFor] = useState<string[]>([]);
  const [people, setPeople] = useState<Person[]>([]);

  useEffect(() => {
    (async () => {
      try {
        await getCurrentUser();
        await loadFeeds();
      } catch {
        router.push(loginHref());
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadFeeds = useCallback(async () => {
    setLoading(true);
    const [rows, persons] = await Promise.all([
      listAllPages<Feed>(client.models.homeCalendarFeed),
      listAllPages<Person>(client.models.homePerson),
    ]);
    setFeeds(rows.sort((a, b) => a.name.localeCompare(b.name)));
    setPeople(householdMembers(persons).sort((a, b) => a.name.localeCompare(b.name)));
    setLoading(false);
  }, []);

  function openCreate() {
    setEditing(null);
    setName("");
    setUrl("");
    setColor(DEFAULT_COLOR);
    setOwner("ASK");
    setUses([...FEED_USES]);
    modal.onOpen();
  }

  function openEdit(feed: Feed) {
    setEditing(feed);
    setName(feed.name);
    setUrl(feed.url);
    setColor(feed.color ?? DEFAULT_COLOR);
    setOwner(feedOwnerValue(feed));
    setUses(feedUsesOf(feed));
    setNewFor((feed.newEventPersonIds ?? []).filter((x): x is string => !!x));
    modal.onOpen();
  }

  async function save(onClose: () => void) {
    if (!name.trim() || !url.trim()) {
      addToast({ title: "Name and URL are required", color: "warning" });
      return;
    }
    if (!uses.length) {
      addToast({ title: "Pick at least one place to use it (or pause the feed)", color: "warning" });
      return;
    }
    const settings = { ...feedOwnerFields(owner), uses, ...(editing && isTwoWayFeed(editing) ? { newEventPersonIds: newFor } : {}) };
    try {
      if (editing) {
        const { errors } = await client.models.homeCalendarFeed.update({
          id: editing.id,
          name: name.trim(),
          url: url.trim(),
          color,
          ...settings,
        });
        if (errors?.length) throw new Error(errors[0].message);
      } else {
        const { errors } = await client.models.homeCalendarFeed.create({
          name: name.trim(),
          url: url.trim(),
          color,
          active: true,
          ...settings,
        });
        if (errors?.length) throw new Error(errors[0].message);
      }
      addToast({
        title: editing ? "Feed updated" : "Feed added",
        description: editing
          ? "Owner and where it's used apply right away; URL changes on the next sync"
          : "First sync runs within 15 minutes",
        color: "success",
      });
      onClose();
      await loadFeeds();
    } catch (err: any) {
      addToast({
        title: "Save failed",
        description: err?.message ?? String(err),
        color: "danger",
      });
    }
  }

  async function toggleActive(feed: Feed) {
    const next = feed.active === false;
    await client.models.homeCalendarFeed.update({ id: feed.id, active: next });
    await loadFeeds();
  }

  /** One two-way feed at most takes the events made in the app. */
  async function toggleWriteNew(feed: Feed) {
    const next = feed.writeNewEvents !== true;
    if (next) {
      for (const f of otherWriteNewFeeds(feeds, feed.id)) await client.models.homeCalendarFeed.update({ id: f.id, writeNewEvents: false });
    }
    await client.models.homeCalendarFeed.update({ id: feed.id, writeNewEvents: next });
    await loadFeeds();
  }

  const [syncing, setSyncing] = useState(false);
  const [connecting, setConnecting] = useState<Feed | null>(null);

  /** Back to read-only: the app stops writing to the iCloud calendar. */
  async function disconnectICloud(feed: Feed) {
    if (!confirm(`Make ${feed.name} read-only again? The app stops writing its edits to iCloud; events already there stay.`)) return;
    const { errors } = await client.models.homeCalendarFeed.update({ id: feed.id, caldavUrl: null, writeNewEvents: false });
    if (errors?.length) addToast({ title: "Couldn't disconnect", description: errors[0].message, color: "danger" });
    await loadFeeds();
  }

  async function handleSyncNow() {
    setSyncing(true);
    try {
      const { data, errors } = await client.mutations.syncCalendarFeeds({});
      if (errors?.length) throw new Error(errors[0].message);
      const r = describeFeedSync(data);
      addToast({ title: r.title, description: r.detail, color: r.ok ? "success" : "warning" });
      await loadFeeds();
    } catch (err: any) {
      addToast({
        title: "Sync failed",
        description: err?.message ?? String(err),
        color: "danger",
      });
    } finally {
      setSyncing(false);
    }
  }

  async function handleDelete(feed: Feed) {
    // Deleting a feed orphans its imported events — we leave them in place
    // to avoid surprising the user. If they want events gone too, they can
    // clear them from the calendar directly.
    if (
      !confirm(
        `Delete feed "${feed.name}"? Imported events will stay on the calendar but will stop syncing.`
      )
    ) {
      return;
    }
    await client.models.homeCalendarFeed.delete({ id: feed.id });
    setFeeds((prev) => prev.filter((f) => f.id !== feed.id));
  }

  function formatLastSync(iso: string | null | undefined): string {
    if (!iso) return "never";
    try {
      return new Date(iso).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
    } catch {
      return iso;
    }
  }

  return (
    <DefaultLayout>
      <div className="max-w-6xl mx-auto px-4 py-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <Button size="sm" isIconOnly variant="light" onPress={() => router.push("/")}>
              <FaArrowLeft />
            </Button>
            <div>
              <h1 className="text-2xl font-bold flex items-center gap-2">
                <FaCalendarAlt className="text-default-500" />
                Calendar feeds
              </h1>
              <p className="text-xs text-default-500">
                External calendars, synced every 15 minutes. ICS / webcal subscriptions are
                read-only; &quot;Make two-way&quot; links one to an iCloud calendar so it also
                gets the app&apos;s edits.
              </p>
            </div>
          </div>
          <div className="flex gap-2">
            {feeds.length > 0 && (
              <Button
                size="sm"
                variant="flat"
                startContent={<FaSyncAlt size={12} />}
                isLoading={syncing}
                onPress={handleSyncNow}
              >
                Sync now
              </Button>
            )}
            <Button
              color="primary"
              size="sm"
              startContent={<FaPlus size={12} />}
              onPress={openCreate}
            >
              Add feed
            </Button>
          </div>
        </div>

        {loading && <p className="text-center text-default-400 py-6">Loading…</p>}

        {!loading && feeds.length === 0 && (
          <Card>
            <CardBody className="text-center py-10 text-default-500">
              <p className="text-sm">No feeds yet.</p>
              <p className="text-xs text-default-400 mt-1">
                Add an iCloud shared calendar, Google Calendar ICS export, or any
                public webcal subscription URL to pull its events into Home Hub.
              </p>
            </CardBody>
          </Card>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 items-start">
          {feeds.map((feed) => {
            const hasError = !!feed.lastSyncError;
            return (
              <Card key={feed.id} className={feed.active === false ? "opacity-60" : ""}>
                <CardHeader className="flex items-start justify-between px-4 pt-3 pb-1 gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className="inline-block w-3 h-3 rounded-sm"
                        style={{ backgroundColor: feed.color ?? DEFAULT_COLOR }}
                        title="Feed colour"
                      />
                      <p className="text-sm font-semibold truncate">{feed.name}</p>
                      {feed.active === false && (
                        <Chip size="sm" variant="flat" color="default">
                          Paused
                        </Chip>
                      )}
                      {hasError && (
                        <Chip size="sm" variant="flat" color="danger">
                          Error
                        </Chip>
                      )}
                      {isTwoWayFeed(feed) && (
                        <Chip size="sm" variant="flat" color="success">
                          Two-way
                        </Chip>
                      )}
                      {typeof feed.eventCount === "number" && !hasError && (
                        <Chip size="sm" variant="flat">
                          {feed.eventCount} event{feed.eventCount === 1 ? "" : "s"}
                        </Chip>
                      )}
                    </div>
                    <div className="flex items-center gap-2 mt-0.5 text-xs text-default-400 flex-wrap">
                      <span className="flex items-center gap-1">
                        <FaSyncAlt size={9} />
                        Last sync: {formatLastSync(feed.lastSyncedAt)}
                      </span>
                    </div>
                    <p className="text-xs text-default-500 mt-0.5">
                      Whose: {feedOwnerLabel(feed, people)} · Used in:{" "}
                      {feedUsesOf(feed).map((u) => FEED_USE_LABELS[u]).join(", ")}
                    </p>
                    {isTwoWayFeed(feed) && (
                      <p className="text-xs text-default-500 mt-0.5 flex items-center gap-2">
                        {feed.writeNewEvents ? "Events made in the app are added here." : "Events made in the app stay in the app."}
                        <button type="button" className="text-primary underline" onClick={() => toggleWriteNew(feed)}>
                          {feed.writeNewEvents ? "Stop" : "Add them here"}
                        </button>
                      </p>
                    )}
                    {isTwoWayFeed(feed) && (feed.newEventPersonIds ?? []).some(Boolean) && (
                      <p className="text-xs text-default-500 mt-0.5">
                        New events for{" "}
                        {(feed.newEventPersonIds ?? []).map((id) => people.find((p) => p.id === id)?.name).filter(Boolean).join(", ") || "someone"} go here.
                      </p>
                    )}
                    <p className="text-xs mt-1 flex items-center gap-3">
                      {/* Only iCloud subscriptions can be linked; a two-way one can always be changed or undone. */}
                      {(canLinkToICloud(feed) || isTwoWayFeed(feed)) && (
                        <button type="button" className="text-primary underline" onClick={() => setConnecting(feed)}>
                          {isTwoWayFeed(feed) ? "Change iCloud link" : "Make two-way (iCloud)"}
                        </button>
                      )}
                      {isTwoWayFeed(feed) && (
                        <button type="button" className="text-default-500 underline" onClick={() => disconnectICloud(feed)}>
                          Disconnect
                        </button>
                      )}
                    </p>
                    <p className="text-xs text-default-400 mt-0.5 truncate font-mono">
                      {feed.url}
                    </p>
                    {hasError && (
                      <p className="text-xs text-danger-500 mt-1">{feed.lastSyncError}</p>
                    )}
                  </div>
                  <div className="flex gap-1 shrink-0 items-center">
                    <Switch
                      size="sm"
                      isSelected={feed.active !== false}
                      onValueChange={() => toggleActive(feed)}
                    />
                    <Button size="sm" isIconOnly variant="light" onPress={() => openEdit(feed)}>
                      <FaPen size={10} />
                    </Button>
                    <Button
                      size="sm"
                      isIconOnly
                      variant="light"
                      color="danger"
                      onPress={() => handleDelete(feed)}
                    >
                      <FaTrash size={10} />
                    </Button>
                  </div>
                </CardHeader>
                <CardBody className="px-4 pt-0 pb-3" />
              </Card>
            );
          })}
        </div>

        <Modal isOpen={modal.isOpen} onOpenChange={modal.onOpenChange} scrollBehavior="inside">
          <ModalContent>
            {(onClose) => (
              <>
                <ModalHeader>{editing ? "Edit feed" : "New feed"}</ModalHeader>
                <ModalBody>
                  <Input
                    label="Name"
                    placeholder="e.g. Cris shared calendar"
                    value={name}
                    onValueChange={setName}
                    isRequired
                  />
                  <Input
                    label="URL"
                    placeholder="webcal://p68-caldav.icloud.com/published/…"
                    value={url}
                    onValueChange={setUrl}
                    description="ICS / webcal / https URL that returns an .ics file."
                    isRequired
                  />
                  <Input
                    label="Color"
                    type="color"
                    value={color}
                    onValueChange={setColor}
                    description="Used to tint imported events on the calendar."
                  />
                  <RadioGroup
                    label="Whose events are these?"
                    value={owner}
                    onValueChange={setOwner}
                    description="Where they go in the week planner. Assigning a single event still overrides this."
                    size="sm"
                  >
                    <Radio value="ASK" description="The week planner asks who each event is for">
                      Assign each event
                    </Radio>
                    {people.map((p) => (
                      <Radio key={p.id} value={p.id}>
                        {p.name}
                      </Radio>
                    ))}
                    <Radio value="HOUSEHOLD">Household</Radio>
                  </RadioGroup>
                  {editing && isTwoWayFeed(editing) && (
                    <CheckboxGroup
                      label="New events for"
                      value={newFor}
                      onValueChange={setNewFor}
                      description="An event made in the app for these people goes to this calendar unless you pick another. Anyone else's goes to the calendar marked “Add them here”."
                      size="sm"
                      orientation="horizontal"
                    >
                      {people.map((p) => (
                        <Checkbox key={p.id} value={p.id}>
                          {p.name}
                        </Checkbox>
                      ))}
                    </CheckboxGroup>
                  )}
                  <CheckboxGroup
                    label="Use it in"
                    value={uses}
                    onValueChange={setUses}
                    size="sm"
                    orientation="horizontal"
                  >
                    {FEED_USES.map((u) => (
                      <Checkbox key={u} value={u}>
                        {FEED_USE_LABELS[u]}
                      </Checkbox>
                    ))}
                  </CheckboxGroup>
                </ModalBody>
                <ModalFooter>
                  <Button variant="light" onPress={onClose}>
                    Cancel
                  </Button>
                  <Button color="primary" onPress={() => save(onClose)}>
                    {editing ? "Save" : "Add"}
                  </Button>
                </ModalFooter>
              </>
            )}
          </ModalContent>
        </Modal>
      </div>
      <ICloudConnectModal feed={connecting} feeds={feeds} onClose={() => setConnecting(null)} onDone={() => void loadFeeds()} />
    </DefaultLayout>
  );
}
