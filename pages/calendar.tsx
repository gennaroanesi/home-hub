"use client";

import { addToast } from "@heroui/react";
import { callOp } from "@/lib/ops-client";
import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { LIVE_MODELS } from "@/lib/live-refresh";
import { useLiveRefresh } from "@/components/use-live-refresh";
import { useRouter } from "next/router";
import { Calendar, dayjsLocalizer, Views, View } from "react-big-calendar";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import { RRule } from "rrule";
import { Button } from "@heroui/button";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  useDisclosure,
} from "@heroui/modal";
import { FaPlus, FaTrash, FaArrowLeft, FaList, FaPlane } from "react-icons/fa";

import DefaultLayout from "@/layouts/default";
import { EventModal } from "@/components/event-modal";
import { TripForm, type TripFormHandle } from "@/components/trip-form";
import { TRIP_TYPE_CONFIG, type TripType, type LegMode, LEG_MODE_LABEL, LEG_MODE_EMOJI, legIsoToLocalDate } from "@/lib/trip";
import { householdMembers } from "@/lib/household";
import { listAllPages } from "@/lib/list-all";
import { eventsFor } from "@/lib/calendar-feeds";
import { hasFeature } from "@/lib/person-features";
import { DAY_STATUS_COLORS, HOUSEHOLD_SWATCH, TRIP_TYPE_COLORS, personEventStyle, solid, tint } from "@/lib/calendar-colors";
import type { Schema } from "@/amplify/data/resource";

import "react-big-calendar/lib/css/react-big-calendar.css";
import { loginHref } from "@/lib/login-redirect";
import { useUrlState } from "@/components/use-url-state";

dayjs.extend(utc);
dayjs.extend(timezone);

const localizer = dayjsLocalizer(dayjs);
const client = generateClient<Schema>({ authMode: "userPool" });

// ── Types ────────────────────────────────────────────────────────────────────

type Person = Schema["homePerson"]["type"];
type Trip = Schema["homeTrip"]["type"];
type Event = Schema["homeCalendarEvent"]["type"];
type Day = Schema["homeCalendarDay"]["type"];
type TripLeg = Schema["homeTripLeg"]["type"];
type TripReservation = Schema["homeTripReservation"]["type"];
type Photo = Schema["homePhoto"]["type"];

type StatusKey =
  | "WORKING_HOME"
  | "WORKING_OFFICE"
  | "TRAVEL"
  | "VACATION"
  | "WEEKEND_HOLIDAY"
  | "PTO"
  | "CHOICE_DAY"
  // Care, for someone with CARE (a baby / kid): lib/person-features.ts
  | "DAYCARE"
  | "NANNY"
  | "WITH_US"
  | "FAMILY_CARE";

interface RbcEvent {
  title: string;
  start: Date;
  end: Date;
  allDay?: boolean;
  resource:
    | { kind: "trip"; trip: Trip }
    | { kind: "event"; event: Event }
    | { kind: "leg"; leg: TripLeg; trip: Trip };
}

// ── Config ───────────────────────────────────────────────────────────────────

// Colors: lib/calendar-colors.ts (pastel fill + a darker ink per status).
const STATUS_CONFIG: Record<StatusKey, { label: string; color: string; ink: string }> = {
  WORKING_HOME: { label: "Working (home)", color: DAY_STATUS_COLORS.WORKING_HOME.fill, ink: DAY_STATUS_COLORS.WORKING_HOME.ink },
  WORKING_OFFICE: { label: "Working (office)", color: DAY_STATUS_COLORS.WORKING_OFFICE.fill, ink: DAY_STATUS_COLORS.WORKING_OFFICE.ink },
  TRAVEL: { label: "Travel", color: DAY_STATUS_COLORS.TRAVEL.fill, ink: DAY_STATUS_COLORS.TRAVEL.ink },
  VACATION: { label: "Vacation", color: DAY_STATUS_COLORS.VACATION.fill, ink: DAY_STATUS_COLORS.VACATION.ink },
  WEEKEND_HOLIDAY: { label: "Weekend/Holiday", color: DAY_STATUS_COLORS.WEEKEND_HOLIDAY.fill, ink: DAY_STATUS_COLORS.WEEKEND_HOLIDAY.ink },
  PTO: { label: "PTO", color: DAY_STATUS_COLORS.PTO.fill, ink: DAY_STATUS_COLORS.PTO.ink },
  CHOICE_DAY: { label: "Choice Day", color: DAY_STATUS_COLORS.CHOICE_DAY.fill, ink: DAY_STATUS_COLORS.CHOICE_DAY.ink },
  DAYCARE: { label: "Daycare", color: DAY_STATUS_COLORS.DAYCARE.fill, ink: DAY_STATUS_COLORS.DAYCARE.ink },
  NANNY: { label: "Nanny", color: DAY_STATUS_COLORS.NANNY.fill, ink: DAY_STATUS_COLORS.NANNY.ink },
  WITH_US: { label: "With us", color: DAY_STATUS_COLORS.WITH_US.fill, ink: DAY_STATUS_COLORS.WITH_US.ink },
  FAMILY_CARE: { label: "Family", color: DAY_STATUS_COLORS.FAMILY_CARE.fill, ink: DAY_STATUS_COLORS.FAMILY_CARE.ink },
};
const CARE_KEYS: StatusKey[] = ["DAYCARE", "NANNY", "WITH_US", "FAMILY_CARE"];

const STATUS_KEYS: StatusKey[] = [
  "WORKING_HOME",
  "WORKING_OFFICE",
  "TRAVEL",
  "VACATION",
  "PTO",
  "CHOICE_DAY",
  "WEEKEND_HOLIDAY",
];

// ── Helpers ──────────────────────────────────────────────────────────────────

function dateKey(d: Date | string): string {
  return dayjs(d).format("YYYY-MM-DD");
}

function isWeekend(d: Date | string): boolean {
  const day = dayjs(d).day();
  return day === 0 || day === 6;
}

// Pick readable text color (black/white) for a given hex background
function contrastText(hex: string): string {
  const h = hex.replace("#", "");
  if (h.length !== 6) return "#fff";
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? "#1a1a1a" : "#fff";
}

// ── Component ────────────────────────────────────────────────────────────────

export default function CalendarPage() {
  const router = useRouter();
  const [people, setPeople] = useState<Person[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [feeds, setFeeds] = useState<Schema["homeCalendarFeed"]["type"][]>([]);
  const [days, setDays] = useState<Map<string, Day[]>>(new Map()); // dateStr → Day[] (one per person)
  // The view, the date shown and the open event live in the URL
  // (?view ?date ?event): a refresh lands on the same week, a link opens the event.
  const [viewParam, setViewParam] = useUrlState("view");
  const [defaultView, setDefaultView] = useState<View>(Views.WEEK);
  const currentView: View = ([Views.MONTH, Views.WEEK, Views.DAY] as View[]).includes(viewParam as View) ? (viewParam as View) : defaultView;
  const setCurrentView = (v: View) => setViewParam(v === defaultView ? null : v);
  const [dateParam, setDateParam] = useUrlState("date");
  const currentDate = useMemo(() => (/^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? new Date(`${dateParam}T12:00:00`) : new Date()), [dateParam]);
  const setCurrentDate = (d: Date) => {
    const ymd = dayjs(d).format("YYYY-MM-DD");
    setDateParam(ymd === dayjs().format("YYYY-MM-DD") ? null : ymd);
  };
  const [eventParam, setEventParam] = useUrlState("event");
  const restoredEvent = useRef(false);
  const [loading, setLoading] = useState(true);
  const [legendOpen, setLegendOpen] = useState(false);

  // Detect mobile viewport once on mount and default to day view
  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches) {
      setDefaultView(Views.DAY);
    }
  }, []);

  // Modals
  const tripModalDisclosure = useDisclosure(); // create + edit
  const eventModalDisclosure = useDisclosure(); // create + edit
  const dayStatusDisclosure = useDisclosure();
  const allTripsDisclosure = useDisclosure();

  // Day status editor state
  const [dayEditorDate, setDayEditorDate] = useState<string>("");

  // The event open in the event modal (null = creating a new event)
  const [selectedEvent, setSelectedEvent] = useState<Event | null>(null);

  // The trip currently being edited in the modal (null = creating a new trip)
  const [selectedTrip, setSelectedTrip] = useState<Trip | null>(null);
  const tripFormRef = useRef<TripFormHandle>(null);

  // All legs across all trips, used for rendering on the calendar
  const [allLegs, setAllLegs] = useState<TripLeg[]>([]);
  const [allReservations, setAllReservations] = useState<TripReservation[]>([]);
  const [allPhotos, setAllPhotos] = useState<Photo[]>([]);
  const [allAlbums, setAllAlbums] = useState<Schema["homeAlbum"]["type"][]>([]);
  const [allAlbumPhotos, setAllAlbumPhotos] = useState<Schema["homeAlbumPhoto"]["type"][]>([]);
  const [photosUploading, setPhotosUploading] = useState(false);
  const [savingTrip, setSavingTrip] = useState(false);

  // ── Auth + data load ──────────────────────────────────────────────────────

  useEffect(() => {
    (async () => {
      try {
        await getCurrentUser();
        await loadAll();
      } catch {
        router.push(loginHref());
      }
    })();
  }, []);

  // Events and day statuses changed elsewhere (another device, Janet, the
  // calendar sync): reload. loadAll is redefined each render, hence the arrow.
  useLiveRefresh(client, LIVE_MODELS.calendar, () => loadAll());

  async function loadAll() {
    setLoading(true);
    const [
      peopleRes,
      tripsRes,
      eventsRes,
      daysRes,
      legsRes,
      reservationsRes,
      photosRes,
      albumsRes,
      albumPhotosRes,
      feedsRes,
    ] = await Promise.all([
      listAllPages<Person>(client.models.homePerson, { limit: 1000 }),
      client.models.homeTrip.list(),
      // Every page: a single list() stops at 100 rows.
      listAllPages<Event>(client.models.homeCalendarEvent, { limit: 1000 }),
      client.models.homeCalendarDay.list({ limit: 1000 }),
      client.models.homeTripLeg.list({ limit: 1000 }),
      client.models.homeTripReservation.list({ limit: 1000 }),
      client.models.homePhoto.list({ limit: 1000 }),
      client.models.homeAlbum.list({ limit: 500 }),
      client.models.homeAlbumPhoto.list({ limit: 5000 }),
      listAllPages<Schema["homeCalendarFeed"]["type"]>(client.models.homeCalendarFeed),
    ]);

    setPeople(peopleRes.filter((p) => p.active));
    setTrips(tripsRes.data ?? []);
    setEvents(eventsFor(eventsRes, feedsRes, "CALENDAR"));
    setFeeds(feedsRes);
    setAllLegs(legsRes.data ?? []);
    setAllReservations(reservationsRes.data ?? []);
    setAllPhotos(photosRes.data ?? []);
    setAllAlbums(albumsRes.data ?? []);
    setAllAlbumPhotos(albumPhotosRes.data ?? []);

    const dayMap = new Map<string, Day[]>();
    for (const d of daysRes.data ?? []) {
      const key = d.date;
      if (!dayMap.has(key)) dayMap.set(key, []);
      dayMap.get(key)!.push(d);
    }
    setDays(dayMap);
    setLoading(false);
  }

  // ── Build RBC events ──────────────────────────────────────────────────────

  const rbcEvents = useMemo<RbcEvent[]>(() => {
    const result: RbcEvent[] = [];

    // Trips as all-day banners
    for (const trip of trips) {
      result.push({
        title: trip.name,
        start: dayjs(trip.startDate).toDate(),
        end: dayjs(trip.endDate).add(1, "day").toDate(), // exclusive
        allDay: true,
        resource: { kind: "trip", trip },
      });
    }

    // Events
    for (const event of events) {
      if (event.recurrence) {
        // Expand recurring event for a ± 2-month window around currentDate
        try {
          const rule = new RRule({
            ...RRule.fromString(event.recurrence).origOptions,
            dtstart: new Date(event.startAt),
          });
          const from = dayjs(currentDate).subtract(2, "month").toDate();
          const to = dayjs(currentDate).add(2, "month").toDate();
          const occurrences = rule.between(from, to, true);
          const duration = event.endAt
            ? new Date(event.endAt).getTime() - new Date(event.startAt).getTime()
            : 60 * 60 * 1000;

          for (const occ of occurrences) {
            result.push({
              title: event.title,
              start: occ,
              end: new Date(occ.getTime() + duration),
              allDay: event.isAllDay ?? false,
              resource: { kind: "event", event },
            });
          }
        } catch {
          // Fall back to single occurrence
          result.push({
            title: event.title,
            start: new Date(event.startAt),
            end: event.endAt ? new Date(event.endAt) : new Date(new Date(event.startAt).getTime() + 60 * 60 * 1000),
            allDay: event.isAllDay ?? false,
            resource: { kind: "event", event },
          });
        }
      } else {
        result.push({
          title: event.title,
          start: new Date(event.startAt),
          end: event.endAt ? new Date(event.endAt) : new Date(new Date(event.startAt).getTime() + 60 * 60 * 1000),
          allDay: event.isAllDay ?? false,
          resource: { kind: "event", event },
        });
      }
    }

    // Trip legs as timed events
    const tripById = new Map(trips.map((t) => [t.id, t]));
    for (const leg of allLegs) {
      if (!leg.departAt) continue;
      const trip = tripById.get(leg.tripId);
      if (!trip) continue;
      // Leg times are local wall-clock at the airport stored with a fake
      // Z suffix — use legIsoToLocalDate so the viewer sees the event on
      // the grid at the HH:mm that was entered, regardless of their
      // browser timezone. (See convention note in lib/trip.ts.)
      const start = legIsoToLocalDate(leg.departAt);
      if (!start) continue;
      const end =
        legIsoToLocalDate(leg.arriveAt) ??
        new Date(start.getTime() + 60 * 60 * 1000);
      const mode = (leg.mode ?? "OTHER") as LegMode;
      const emoji = LEG_MODE_EMOJI[mode];
      let title = emoji;
      if (mode === "COMMERCIAL_FLIGHT" && (leg.airline || leg.flightNumber)) {
        title += ` ${leg.airline ?? ""} ${leg.flightNumber ?? ""}`.trim();
      } else if (leg.fromLocation || leg.toLocation) {
        const from = (leg.fromLocation as any)?.city ?? "";
        const to = (leg.toLocation as any)?.city ?? "";
        title += ` ${from}${from && to ? " → " : ""}${to}`;
      } else {
        title += ` ${LEG_MODE_LABEL[mode]}`;
      }
      result.push({
        title,
        start,
        end,
        allDay: false,
        resource: { kind: "leg", leg, trip },
      });
    }

    return result;
  }, [trips, events, allLegs, currentDate]);

  // ── Day status helpers ────────────────────────────────────────────────────

  function statusFor(date: Date, personId: string): StatusKey | null {
    const key = dateKey(date);
    const dayRecords = days.get(key) ?? [];
    const record = dayRecords.find((d) => d.personId === personId);
    if (record?.status) return record.status as StatusKey;
    // Fallback: weekends
    if (isWeekend(date)) return "WEEKEND_HOLIDAY";
    return null;
  }

  // Calendar stripes + day-status editor only show household members
  // (home-users group — see lib/household.ts). Non-household people —
  // kids, extended family, pets, etc. — stay available for task and
  // event assignment but don't get their own row on the calendar.
  // Sorted by name: the list comes back in no particular order, and the
  // legend and stripes shouldn't reshuffle on every load.
  const householdPeople = useMemo(
    () => householdMembers(people).sort((a, b) => a.name.localeCompare(b.name)),
    [people]
  );

  // Custom day cell wrapper: renders one stripe per household member at the top
  const DateCellWrapper: React.ComponentType<any> = useCallback(
    ({ children, value }) => {
      const stripes = householdPeople.map((person) => {
        const status = statusFor(value, person.id);
        const color = status ? STATUS_CONFIG[status].color : "transparent";
        return (
          <div
            key={person.id}
            style={{
              backgroundColor: color,
              flex: 1,
              minHeight: "4px",
            }}
            title={status ? `${person.name}: ${STATUS_CONFIG[status].label}` : person.name}
          />
        );
      });

      return (
        <div className="rbc-day-bg" style={{ display: "flex", flexDirection: "column", position: "relative" }}>
          <div style={{ display: "flex", width: "100%", gap: "2px", padding: "2px" }}>
            {stripes}
          </div>
          {children}
        </div>
      );
    },
    [householdPeople, days]
  );

  // ── Event styling ─────────────────────────────────────────────────────────

  const eventPropGetter = useCallback((event: RbcEvent) => {
    if (event.resource.kind === "trip") {
      const tripType = event.resource.trip.type as TripType;
      const sw = TRIP_TYPE_COLORS[tripType] ?? HOUSEHOLD_SWATCH;
      return {
        style: {
          backgroundColor: sw.fill,
          color: sw.ink,
          borderLeft: `3px solid ${sw.ink}`,
          border: "none",
          borderRadius: "3px",
          fontWeight: 600,
          fontSize: "0.75rem",
          padding: "1px 6px",
        },
      };
    }
    if (event.resource.kind === "leg") {
      // Use the parent trip's color so legs visually belong to their trip
      const tripType = event.resource.trip.type as TripType;
      const sw = TRIP_TYPE_COLORS[tripType] ?? TRIP_TYPE_COLORS.FLYING;
      return {
        style: {
          backgroundColor: sw.fill,
          color: sw.ink,
          borderLeft: `3px solid ${sw.ink}`,
          border: "none",
          borderRadius: "3px",
          fontWeight: 600,
          fontSize: "0.7rem",
          padding: "1px 4px",
        },
      };
    }
    // Everyone's events in their person's color (lib/calendar-colors.ts):
    // a pastel tint, with the color itself as the left edge. Feed events
    // count as their owners' (eventsFor fills in the feed's owners when an
    // event has nobody); with nobody, a feed event takes a tint of the
    // feed's color and a native one the household grey.
    const ev = event.resource.event;
    const assigned = (ev.assignedPersonIds ?? []).filter((id): id is string => !!id);
    const household = householdPeople.length > 0 && householdPeople.every((p) => assigned.includes(p.id));
    const owners = household
      ? []
      : assigned.map((id) => people.find((p) => p.id === id)).filter((p): p is Person => !!p);
    const feed = ev.feedId ? feeds.find((f) => f.id === ev.feedId) : undefined;
    const look = owners.length
      ? personEventStyle(owners.map((p) => p.color))
      : feed?.color
        ? { background: tint(feed.color), borderLeft: `3px solid ${solid(feed.color)}`, color: "#1F2937" }
        : personEventStyle([]);
    return {
      style: {
        ...look,
        border: "none",
        borderLeft: look.borderLeft,
        borderRadius: "3px",
        fontSize: "0.75rem",
        ...(ev.feedId ? { fontStyle: "italic" as const } : {}),
      },
    };
  }, [people, householdPeople, feeds]);

  // ── Handlers ──────────────────────────────────────────────────────────────

  function handleSelectSlot({ start }: { start: Date; end: Date }) {
    // Click a day (month view) → open status editor
    setDayEditorDate(dateKey(start));
    dayStatusDisclosure.onOpen();
  }

  function handleSelectEvent(rbcEvent: RbcEvent) {
    if (rbcEvent.resource.kind === "trip") {
      openEditTrip(rbcEvent.resource.trip);
    } else if (rbcEvent.resource.kind === "leg") {
      // Clicking a leg opens the parent trip's edit modal
      openEditTrip(rbcEvent.resource.trip);
    } else {
      openEditEvent(rbcEvent.resource.event);
    }
  }

  function openNewEvent() {
    setSelectedEvent(null);
    eventModalDisclosure.onOpen();
  }

  function openEditEvent(event: Event) {
    setSelectedEvent(event);
    eventModalDisclosure.onOpen();
    if (event.id) setEventParam(event.id);
  }

  // ?event=… opens that event once events are in (and shows its day).
  useEffect(() => {
    if (restoredEvent.current || loading) return;
    restoredEvent.current = true;
    if (!eventParam) return;
    const ev = events.find((e) => e.id === eventParam);
    if (!ev) return setEventParam(null);
    openEditEvent(ev);
    if (!dateParam && ev.startAt) setCurrentDate(new Date(ev.startAt));
  }, [loading, events]); // eslint-disable-line react-hooks/exhaustive-deps

  function openNewTrip() {
    setSelectedTrip(null);
    setPhotosUploading(false);
    tripModalDisclosure.onOpen();
  }

  function openEditTrip(trip: Trip) {
    setSelectedTrip(trip);
    setPhotosUploading(false);
    tripModalDisclosure.onOpen();
  }

  async function handleSaveTrip(onClose: () => void) {
    setSavingTrip(true);
    try {
      const saved = await tripFormRef.current?.save();
      if (saved) {
        onClose();
        await loadAll();
      }
    } finally {
      setSavingTrip(false);
    }
  }

  async function handleDeleteTrip(onClose: () => void) {
    const ok = await tripFormRef.current?.delete();
    if (ok) {
      onClose();
      await loadAll();
    }
  }

  async function setDayStatus(personId: string, status: StatusKey | null) {
    // The shared op keeps a day that still has notes, a trip, a place or PTO when the status is cleared.
    const res = await callOp(client, "set_day_status", { personId, dates: [dayEditorDate], status: status as any }); // eslint-disable-line @typescript-eslint/no-explicit-any
    if ("error" in res) addToast({ title: "Couldn't set the day", description: res.error, color: "danger" });
    await loadAll();
  }

  function personName(id: string): string {
    return people.find((p) => p.id === id)?.name ?? "Unknown";
  }

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <DefaultLayout>
      <div className="max-w-7xl mx-auto px-2 sm:px-4 py-3 sm:py-6">
        {/* Header */}
        <div className="flex items-center justify-between mb-3 sm:mb-4 gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Button size="sm" isIconOnly variant="light" onPress={() => router.push("/")}>
              <FaArrowLeft />
            </Button>
            <h1 className="text-xl sm:text-2xl font-bold text-foreground truncate">Calendar</h1>
            {loading && <span className="hidden sm:inline text-xs text-default-400 animate-pulse">Loading…</span>}
          </div>
          <div className="flex gap-1 sm:gap-2 flex-shrink-0">
            {/* Mobile: icon-only buttons */}
            <Button
              size="sm"
              isIconOnly
              variant="flat"
              onPress={allTripsDisclosure.onOpen}
              className="sm:hidden"
              aria-label="All trips"
            >
              <FaList size={12} />
            </Button>
            <Button
              size="sm"
              isIconOnly
              variant="flat"
              onPress={openNewTrip}
              className="sm:hidden"
              aria-label="New trip"
            >
              <FaPlane size={12} />
            </Button>
            <Button
              size="sm"
              isIconOnly
              color="primary"
              onPress={openNewEvent}
              className="sm:hidden"
              aria-label="New event"
            >
              <FaPlus size={12} />
            </Button>

            {/* Desktop: full buttons */}
            <Button size="sm" variant="flat" startContent={<FaList size={12} />} onPress={allTripsDisclosure.onOpen} className="hidden sm:inline-flex">
              All Trips
            </Button>
            <Button size="sm" variant="flat" startContent={<FaPlus size={12} />} onPress={openNewTrip} className="hidden sm:inline-flex">
              New Trip
            </Button>
            <Button size="sm" color="primary" startContent={<FaPlus size={12} />} onPress={openNewEvent} className="hidden sm:inline-flex">
              New Event
            </Button>
          </div>
        </div>

        {/* Legend — collapsed on mobile, inline on desktop */}
        {people.length > 0 && (
          <>
            {/* Mobile: collapsible */}
            <div className="sm:hidden mb-2">
              <button
                type="button"
                className="text-xs text-default-500 underline"
                onClick={() => setLegendOpen((o) => !o)}
              >
                {legendOpen ? "Hide legend" : "Show legend"}
              </button>
              {legendOpen && (
                <div className="flex flex-wrap items-center gap-2 mt-2 text-xs text-default-500">
                  {householdPeople.map((p) => (
                    <div key={p.id} className="flex items-center gap-1">
                      <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: solid(p.color) }} />
                      <span>{p.name}</span>
                    </div>
                  ))}
                  <div className="h-4 w-px bg-default-200 mx-1" />
                  {Object.entries(STATUS_CONFIG).map(([, { label, color, ink }]) => (
                    <div key={label} className="flex items-center gap-1">
                      <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: color, boxShadow: `inset 0 0 0 1px ${ink}55` }} />
                      <span>{label}</span>
                    </div>
                  ))}
                  <div className="h-4 w-px bg-default-200 mx-1" />
                  {Object.entries(TRIP_TYPE_COLORS).map(([type, sw]) => (
                    <div key={type} className="flex items-center gap-1">
                      <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: sw.fill, boxShadow: `inset 3px 0 0 ${sw.ink}` }} />
                      <span>{TRIP_TYPE_CONFIG[type as TripType]?.label ?? type} trip</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Desktop: inline */}
            <div className="hidden sm:flex flex-wrap items-center gap-4 mb-3 text-xs text-default-500">
              {householdPeople.map((p) => (
                <div key={p.id} className="flex items-center gap-1.5">
                  <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: solid(p.color) }} />
                  <span>{p.name}</span>
                </div>
              ))}
              <div className="h-4 w-px bg-default-200 mx-1" />
              {Object.entries(STATUS_CONFIG).map(([, { label, color, ink }]) => (
                <div key={label} className="flex items-center gap-1.5">
                  <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: color, boxShadow: `inset 0 0 0 1px ${ink}55` }} />
                  <span>{label}</span>
                </div>
              ))}
              <div className="h-4 w-px bg-default-200 mx-1" />
              {Object.entries(TRIP_TYPE_COLORS).map(([type, sw]) => (
                <div key={type} className="flex items-center gap-1.5">
                  <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: sw.fill, boxShadow: `inset 3px 0 0 ${sw.ink}` }} />
                  <span>{TRIP_TYPE_CONFIG[type as TripType]?.label ?? type} trip</span>
                </div>
              ))}
            </div>
          </>
        )}

        {/* Calendar */}
        <div className="calendar-container" style={{ height: "calc(100dvh - 180px)" }}>
          <Calendar
            localizer={localizer}
            events={rbcEvents}
            startAccessor="start"
            endAccessor="end"
            defaultView={Views.WEEK}
            view={currentView}
            onView={setCurrentView}
            views={[Views.MONTH, Views.WEEK, Views.DAY]}
            date={currentDate}
            onNavigate={setCurrentDate}
            selectable
            onSelectSlot={handleSelectSlot}
            onSelectEvent={handleSelectEvent}
            eventPropGetter={eventPropGetter}
            components={{ dateCellWrapper: DateCellWrapper }}
          />
        </div>

        {/* ── Event Modal (create + edit) ──────────────────────────────── */}
        <EventModal
          isOpen={eventModalDisclosure.isOpen}
          onOpenChange={(open) => {
            eventModalDisclosure.onOpenChange();
            if (!open) setEventParam(null);
          }}
          event={selectedEvent}
          people={people}
          trips={trips}
          feeds={feeds}
          onSaved={loadAll}
        />

        {/* ── Trip Modal (create + edit) ───────────────────────────────── */}
        <Modal isOpen={tripModalDisclosure.isOpen} onOpenChange={tripModalDisclosure.onOpenChange} size="lg" scrollBehavior="inside">
          <ModalContent>
            {(onClose) => (
              <>
                <ModalHeader>{selectedTrip ? "Edit Trip" : "New Trip"}</ModalHeader>
                <ModalBody>
                  <TripForm
                    ref={tripFormRef}
                    trip={selectedTrip}
                    people={people}
                    allLegs={allLegs}
                    allReservations={allReservations}
                    allPhotos={allPhotos}
                    albums={allAlbums}
                    albumPhotos={allAlbumPhotos}
                    onPhotosChanged={loadAll}
                    onUploadingChange={setPhotosUploading}
                  />
                </ModalBody>
                <ModalFooter>
                  {selectedTrip && (
                    <Button
                      color="danger"
                      variant="light"
                      startContent={<FaTrash size={12} />}
                      onPress={() => handleDeleteTrip(onClose)}
                      isDisabled={photosUploading || savingTrip}
                    >
                      Delete
                    </Button>
                  )}
                  <Button variant="light" onPress={onClose} isDisabled={photosUploading || savingTrip}>
                    Cancel
                  </Button>
                  <Button
                    color="primary"
                    onPress={() => handleSaveTrip(onClose)}
                    isDisabled={photosUploading || savingTrip}
                  >
                    {photosUploading
                      ? "Uploading photos…"
                      : savingTrip
                      ? "Saving…"
                      : selectedTrip
                      ? "Save"
                      : "Create"}
                  </Button>
                </ModalFooter>
              </>
            )}
          </ModalContent>
        </Modal>

        {/* ── All Trips Modal ─────────────────────────────────────────── */}
        <Modal isOpen={allTripsDisclosure.isOpen} onOpenChange={allTripsDisclosure.onOpenChange} size="2xl">
          <ModalContent>
            {(onClose) => (
              <>
                <ModalHeader>All Trips ({trips.length})</ModalHeader>
                <ModalBody>
                  {trips.length === 0 ? (
                    <p className="text-center text-default-300 py-8">No trips yet</p>
                  ) : (
                    <div className="space-y-2 max-h-[60vh] overflow-y-auto">
                      {[...trips]
                        .sort((a, b) => a.startDate.localeCompare(b.startDate))
                        .map((trip) => {
                          const tripType = trip.type as TripType;
                          const color = TRIP_TYPE_CONFIG[tripType]?.color ?? "#999";
                          const dest = (trip.destination ?? {}) as any;
                          const destStr = dest.city
                            ? dest.country
                              ? `${dest.city}, ${dest.country}`
                              : dest.city
                            : "";
                          return (
                            <button
                              key={trip.id}
                              type="button"
                              className="w-full text-left p-3 rounded-md border border-default-200 hover:bg-default-50 flex items-start gap-3"
                              onClick={() => {
                                onClose();
                                openEditTrip(trip);
                              }}
                            >
                              <div
                                className="w-2 self-stretch rounded-sm"
                                style={{ backgroundColor: color }}
                              />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-baseline justify-between gap-2">
                                  <p className="font-medium text-sm truncate">{trip.name}</p>
                                  <span className="text-xs text-default-400 flex-shrink-0">
                                    {dayjs(trip.startDate).format("MMM D")} – {dayjs(trip.endDate).format("MMM D, YYYY")}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 text-xs text-default-500 mt-0.5">
                                  <span>{TRIP_TYPE_CONFIG[tripType]?.label ?? trip.type}</span>
                                  {destStr && (
                                    <>
                                      <span>·</span>
                                      <span className="truncate">{destStr}</span>
                                    </>
                                  )}
                                  {(trip.participantIds ?? []).length > 0 && (
                                    <>
                                      <span>·</span>
                                      <span className="truncate">
                                        {(trip.participantIds ?? [])
                                          .filter((id): id is string => !!id)
                                          .map(personName)
                                          .join(", ")}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                    </div>
                  )}
                </ModalBody>
                <ModalFooter>
                  <Button onPress={onClose}>Close</Button>
                </ModalFooter>
              </>
            )}
          </ModalContent>
        </Modal>

        {/* ── Day Status Editor ───────────────────────────────────────── */}
        <Modal isOpen={dayStatusDisclosure.isOpen} onOpenChange={dayStatusDisclosure.onOpenChange}>
          <ModalContent>
            {(onClose) => (
              <>
                <ModalHeader>
                  {dayEditorDate ? dayjs(dayEditorDate).format("dddd, MMM D, YYYY") : ""}
                </ModalHeader>
                <ModalBody>
                  {householdPeople.map((person) => {
                    const existing = (days.get(dayEditorDate) ?? []).find((d) => d.personId === person.id);
                    const current = existing?.status as StatusKey | undefined;
                    return (
                      <div key={person.id} className="mb-3">
                        <label className="text-sm font-medium mb-1 block">{person.name}</label>
                        <div className="flex flex-wrap gap-1.5">
                          <Button
                            size="sm"
                            variant={!current ? "solid" : "flat"}
                            onPress={() => setDayStatus(person.id, null)}
                          >
                            —
                          </Button>
                          {(hasFeature(person, "WORK") ? STATUS_KEYS : hasFeature(person, "CARE") ? CARE_KEYS : STATUS_KEYS).map((key) => (
                            <Button
                              key={key}
                              size="sm"
                              variant={current === key ? "solid" : "flat"}
                              style={
                                current === key
                                  ? { backgroundColor: STATUS_CONFIG[key].color, color: STATUS_CONFIG[key].ink }
                                  : {}
                              }
                              onPress={() => setDayStatus(person.id, key)}
                            >
                              {STATUS_CONFIG[key].label}
                            </Button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </ModalBody>
                <ModalFooter>
                  <Button color="primary" onPress={onClose}>Done</Button>
                </ModalFooter>
              </>
            )}
          </ModalContent>
        </Modal>

      </div>
    </DefaultLayout>
  );
}
