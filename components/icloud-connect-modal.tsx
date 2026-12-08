"use client";

// "Make two-way (iCloud)" on the Calendar feeds page: link a feed to an
// iCloud calendar so the app's edits are written back (lib/calendar-sync.ts).
// 1. Apple ID + app-specific password (or the saved one) → its calendars,
//    checked by /api/calendar/icloud.
// 2. Pick the calendar, and whether events made in the app go there →
//    the login is saved (Secrets Manager), the feed gets caldavUrl, and the
//    first sync runs. Same steps as scripts/setup-icloud-caldav.ts.

import React, { useEffect, useState } from "react";
import { generateClient } from "aws-amplify/data";
import { Button } from "@heroui/button";
import { Input } from "@heroui/input";
import { Checkbox } from "@heroui/checkbox";
import { Radio, RadioGroup } from "@heroui/radio";
import { Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "@heroui/modal";
import { addToast } from "@heroui/react";

import type { Schema } from "@/amplify/data/resource";
import { canListICloud, defaultICloudCalendar, otherWriteNewFeeds, titleOverridesOf, type ICloudCalendar } from "@/lib/calendar-feeds";

const client = generateClient<Schema>({ authMode: "userPool" });

type Feed = Schema["homeCalendarFeed"]["type"];
type Calendar = ICloudCalendar;

async function call(body: Record<string, unknown>): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await fetch("/api/calendar/icloud", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error ?? `Request failed (${r.status})`);
  return out;
}

export function ICloudConnectModal({
  feed,
  feeds,
  onClose,
  onDone,
}: {
  feed: Feed | null;
  feeds: Feed[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [savedId, setSavedId] = useState<string | null>(null);
  const [useSaved, setUseSaved] = useState(false);
  const [appleId, setAppleId] = useState("");
  const [password, setPassword] = useState("");
  const [calendars, setCalendars] = useState<Calendar[] | null>(null);
  const [pick, setPick] = useState("");
  const [writeNew, setWriteNew] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!feed) return;
    setCalendars(null);
    setPassword("");
    setError(null);
    setPick(feed.caldavUrl ?? "");
    setWriteNew(feed.writeNewEvents !== false);
    call({ action: "status" })
      .then((s) => {
        setSavedId(s.appleId ?? null);
        setUseSaved(!!s.appleId);
        if (s.appleId) setAppleId(s.appleId);
      })
      .catch(() => setSavedId(null));
  }, [feed]);

  const creds = () => (useSaved ? {} : { appleId: appleId.trim(), password });

  async function listCalendars() {
    setBusy(true);
    setError(null);
    try {
      const out = await call({ action: "calendars", ...creds() });
      setCalendars(out.calendars);
      setPick(defaultICloudCalendar(out.calendars as Calendar[], feed));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function connect() {
    if (!feed || !pick) return;
    // Meetings renamed in the app stay in the app (isTwoWayFeed, lib/calendar-feeds.ts).
    if (Object.keys(titleOverridesOf(feed)).length) {
      setError("This calendar has meetings renamed in the app, and those names must never be written to a calendar. Clear the renames first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (!useSaved) await call({ action: "save", appleId: appleId.trim(), password });
      // One two-way feed at most takes the events made in the app.
      if (writeNew) for (const f of feed ? otherWriteNewFeeds(feeds, feed.id) : []) await client.models.homeCalendarFeed.update({ id: f.id, writeNewEvents: false });
      const { errors } = await client.models.homeCalendarFeed.update({ id: feed.id, caldavUrl: pick, writeNewEvents: writeNew });
      if (errors?.length) throw new Error(errors[0].message);
      const cal = calendars?.find((c) => c.url === pick);
      addToast({ title: `${feed.name} is two-way`, description: `Linked to "${cal?.name ?? "iCloud"}". Syncing now…`, color: "success" });
      onDone();
      onClose();
      const { data, errors: syncErrors } = await client.mutations.syncCalendarFeeds({});
      const feedErrs = [...(syncErrors ?? []).map((e) => e.message), ...(data?.errors ?? []).filter((x): x is string => !!x)];
      addToast(
        feedErrs.length
          ? { title: "First sync had errors", description: feedErrs.join("; ").slice(0, 200), color: "warning" }
          : { title: "Synced", description: `${data?.created ?? 0} new, ${data?.updated ?? 0} updated`, color: "success" },
      );
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const canList = canListICloud(useSaved, appleId, password);

  return (
    <Modal isOpen={!!feed} onOpenChange={(open) => !open && onClose()} size="lg" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader className="flex-col items-start gap-0.5">
          <span>Make &quot;{feed?.name}&quot; two-way</span>
          <span className="text-xs font-normal text-default-500">Edits in the app are written back to the iCloud calendar you pick.</span>
          {/* Which subscription this is, so the right feed gets linked. */}
          <span className="text-[11px] font-normal font-mono text-default-400 truncate max-w-full">{feed?.url}</span>
        </ModalHeader>
        <ModalBody className="gap-3">
          {savedId && (
            <Checkbox isSelected={useSaved} onValueChange={setUseSaved}>
              <span className="text-sm">Use the saved login ({savedId})</span>
            </Checkbox>
          )}
          {!useSaved && (
            <>
              <p className="text-xs text-default-500">
                Use the Apple ID that has this calendar and can edit it, with an <b>app-specific password</b>: on account.apple.com → Sign-In and
                Security → App-Specific Passwords → + (name it &quot;Home Hub&quot;). Not the Apple ID&apos;s own password.
              </p>
              <Input label="Apple ID" type="email" autoComplete="username" value={appleId} onValueChange={setAppleId} />
              <Input
                label="App-specific password"
                type="password"
                autoComplete="off"
                placeholder="xxxx-xxxx-xxxx-xxxx"
                value={password}
                onValueChange={setPassword}
              />
            </>
          )}
          <div>
            <Button variant="flat" onPress={listCalendars} isLoading={busy && !calendars} isDisabled={!canList || busy}>
              {calendars ? "Check again" : "Check and list calendars"}
            </Button>
          </div>

          {calendars && (
            <>
              {calendars.length === 0 ? (
                <p className="text-sm text-warning-600">That Apple ID has no calendars.</p>
              ) : (
                <RadioGroup label="Calendar to link" value={pick} onValueChange={setPick}>
                  {calendars.map((c) => (
                    <Radio key={c.url} value={c.url} isDisabled={!c.writable} description={c.writable ? undefined : "Read-only for this Apple ID"}>
                      {c.name}
                    </Radio>
                  ))}
                </RadioGroup>
              )}
              <Checkbox isSelected={writeNew} onValueChange={setWriteNew}>
                <span className="text-sm">Events made in the app go to this calendar too</span>
              </Checkbox>
            </>
          )}
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>
            Cancel
          </Button>
          <Button color="primary" onPress={connect} isLoading={busy && !!calendars} isDisabled={!pick || busy || !calendars}>
            Connect
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
