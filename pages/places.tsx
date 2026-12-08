// Places (docs/location.md): where everyone is now (where_is, from their
// phones), and the household's saved places (list_places / save_place /
// delete_place), which the phones watch for arrivals and departures. Sharing
// is turned on from the phone app (More → Places), which is what reports.
// The phone's twin is mobile/app/(tabs)/more/places.tsx; rules lib/location.ts.

import React, { useCallback, useEffect, useState } from "react";
import { generateClient } from "aws-amplify/data";
import { Button } from "@heroui/button";
import { Card, CardBody } from "@heroui/card";
import { Chip } from "@heroui/chip";
import { Input } from "@heroui/input";
import { Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "@heroui/modal";
import { Spinner } from "@heroui/spinner";
import { addToast } from "@heroui/react";
import { FaChevronLeft, FaChevronRight, FaEyeSlash, FaLocationArrow, FaMapMarkerAlt, FaMapPin, FaPlus, FaRoute, FaSync, FaTrash } from "react-icons/fa";

import DefaultLayout from "@/layouts/default";
import type { Schema } from "@/amplify/data/resource";
import { callOp } from "@/lib/ops-client";
import type { OpOutput } from "@/lib/ops/registry";
import { useUrlDetail, useUrlState } from "@/components/use-url-state";
import { ShareLinkButton } from "@/components/share-link";
import { DEFAULT_RADIUS_METERS, PLACE_KINDS, PLACE_KIND_LABELS, mapsLink, type PlaceKind } from "@/lib/location";
import { searchPlaces, shortLabel, type GeocodeResult } from "@/lib/geocode";
import { trailMapHtml } from "@/lib/trail-map";

const client = generateClient<Schema>({ authMode: "userPool" });

type Place = OpOutput<"list_places">["places"][number];
type Where = OpOutput<"where_is">["people"][number];

const RADII = [75, 150, 300, 500, 1000];

export default function PlacesPage() {
  const [places, setPlaces] = useState<Place[]>([]);
  const [people, setPeople] = useState<Where[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // null = closed, "new" = add, else the place being edited.
  const [editing, setEditing] = useState<Place | "new" | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [p, w] = await Promise.all([callOp(client, "list_places", {}), callOp(client, "where_is", {})]);
    if ("error" in p) setError(p.error);
    else {
      setError(null);
      setPlaces(p.result.places);
    }
    if (!("error" in w)) setPeople(w.result.people);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setPlaceParam = useUrlDetail("place", places, !loading, (p) => setEditing(p));
  // The day view of someone's trail: ?trail=<personId>&day=YYYY-MM-DD.
  const [trailFor, setTrailFor] = useUrlState("trail");
  const [trailDay, setTrailDay] = useUrlState("day");
  const open = (p: Place | "new" | null) => {
    setEditing(p);
    setPlaceParam(p && p !== "new" ? p.id : null);
  };

  return (
    <DefaultLayout>
      <div className="max-w-6xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-4 gap-2">
          <div className="flex items-center gap-3">
            <FaMapMarkerAlt className="text-primary" size={20} />
            <div>
              <h1 className="text-2xl font-bold text-foreground">Places</h1>
              <p className="text-xs text-default-400">Where everyone is, from their phones · turn sharing on in the phone app (More → Places)</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="flat" isIconOnly aria-label="Refresh" onPress={load} isDisabled={loading}>
              <FaSync size={12} className={loading ? "animate-spin" : ""} />
            </Button>
            <Button size="sm" color="primary" startContent={<FaPlus size={12} />} onPress={() => open("new")}>
              Add place
            </Button>
          </div>
        </div>

        {error && <p className="text-danger text-sm mb-3">{error}</p>}

        <h2 className="text-sm font-semibold text-default-500 uppercase tracking-wide mb-2">Where everyone is</h2>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 items-start mb-6">
          {loading && !people.length ? (
            <Spinner size="sm" />
          ) : people.length === 0 ? (
            <p className="text-sm text-default-400 lg:col-span-2">Nobody yet.</p>
          ) : (
            people.map((p) => (
              <Card key={p.personId} shadow="sm">
                <CardBody className="flex flex-row items-center gap-3">
                  {p.sharing === "ON" ? (
                    p.placeName ? <FaMapPin className="text-primary shrink-0" /> : <FaLocationArrow className="text-primary shrink-0" />
                  ) : (
                    <FaEyeSlash className="text-default-300 shrink-0" />
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold">{p.name}</p>
                    <p className="text-sm text-default-500">{p.text}</p>
                  </div>
                  {p.trailDays > 0 && (
                    <Button size="sm" variant="flat" startContent={<FaRoute size={11} />} onPress={() => setTrailFor(p.personId, { push: true })}>
                      Day
                    </Button>
                  )}
                  {p.position && (
                    <Button as="a" href={p.position.mapsUrl} target="_blank" rel="noreferrer" size="sm" variant="flat">
                      Map
                    </Button>
                  )}
                </CardBody>
              </Card>
            ))
          )}
        </div>

        <h2 className="text-sm font-semibold text-default-500 uppercase tracking-wide mb-2">Saved places</h2>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 items-start">
          {!loading && places.length === 0 && (
            <p className="text-sm text-default-400 lg:col-span-2">No places yet. Add home, work, daycare and the stores you go to: the phones notice arriving and leaving them.</p>
          )}
          {places.map((p) => (
            <Card key={p.id} shadow="sm" isPressable onPress={() => open(p)}>
              <CardBody className="flex flex-row items-center gap-3">
                <FaMapPin className="text-primary shrink-0" />
                <div className="flex-1 min-w-0 text-left">
                  <p className="font-medium">{p.name}</p>
                  <p className="text-xs text-default-500 truncate">{[p.address, `${p.radiusMeters} m around`].filter(Boolean).join(" · ")}</p>
                </div>
                {p.kind && (
                  <Chip size="sm" variant="flat">
                    {PLACE_KIND_LABELS[p.kind as PlaceKind] ?? p.kind}
                  </Chip>
                )}
              </CardBody>
            </Card>
          ))}
        </div>
      </div>

      <PlaceModal place={editing === "new" ? null : editing} isOpen={editing !== null} onClose={() => open(null)} onSaved={load} />
      <TrailDayModal
        personId={trailFor || null}
        name={people.find((p) => p.personId === trailFor)?.name ?? ""}
        day={trailDay || null}
        onDay={(d) => setTrailDay(d)}
        onClose={() => {
          setTrailFor(null);
          setTrailDay(null);
        }}
      />
    </DefaultLayout>
  );
}

function PlaceModal({ place, isOpen, onClose, onSaved }: { place: Place | null; isOpen: boolean; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PlaceKind | null>(null);
  const [radius, setRadius] = useState(DEFAULT_RADIUS_METERS);
  const [address, setAddress] = useState("");
  const [point, setPoint] = useState<{ latitude: number; longitude: number } | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName(place?.name ?? "");
    setKind((place?.kind as PlaceKind) ?? null);
    setRadius(place?.radiusMeters ?? DEFAULT_RADIUS_METERS);
    setAddress(place?.address ?? "");
    setPoint(place ? { latitude: place.latitude, longitude: place.longitude } : null);
    setQuery("");
    setResults([]);
  }, [isOpen, place]);

  useEffect(() => {
    if (query.trim().length < 3) {
      setResults([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      searchPlaces(query, point, ctrl.signal)
        .then(setResults)
        .catch(() => {});
    }, 400);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
    // Results near the picked point come first.
  }, [query, point]);

  function pick(r: GeocodeResult) {
    setResults([]);
    setQuery("");
    setPoint({ latitude: r.latitude, longitude: r.longitude });
    setAddress(r.label);
    if (!name.trim()) setName(shortLabel(r.label));
  }

  function hereNow() {
    if (!navigator.geolocation) return addToast({ title: "This browser can't read your location", color: "warning" });
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPoint({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
        setAddress("");
        setBusy(false);
      },
      (err) => {
        addToast({ title: "Couldn't read your location", description: err.message, color: "warning" });
        setBusy(false);
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  async function save() {
    if (!name.trim()) return addToast({ title: "Give the place a name", color: "warning" });
    if (!point) return addToast({ title: "Pick where it is", description: "Search an address, or use where you are now.", color: "warning" });
    setBusy(true);
    const r = await callOp(client, "save_place", { ...(place ? { id: place.id } : {}), name: name.trim(), kind, radiusMeters: radius, address: address || null, ...point });
    setBusy(false);
    if ("error" in r) return addToast({ title: "Couldn't save", description: r.error, color: "danger" });
    await onSaved();
    onClose();
  }

  async function remove() {
    if (!place || !confirm(`Delete ${place.name}? The phones stop watching it; past arrivals and departures stay until they expire.`)) return;
    const r = await callOp(client, "delete_place", { id: place.id });
    if ("error" in r) return addToast({ title: "Couldn't delete", description: r.error, color: "danger" });
    await onSaved();
    onClose();
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader className="flex items-center justify-between gap-2 pr-10">
          <span>{place ? "Edit place" : "New place"}</span>
          {place && <ShareLinkButton path={`/places?place=${place.id}`} />}
        </ModalHeader>
        <ModalBody className="gap-3">
          <div>
            <Input label="Where" size="sm" value={query} onValueChange={setQuery} placeholder="Search an address or a store (e.g. Target)" />
            {results.length > 0 && (
              <div className="mt-1 border border-default-200 rounded-lg divide-y divide-default-100">
                {results.map((r) => (
                  <button key={`${r.latitude},${r.longitude}`} type="button" onClick={() => pick(r)} className="block w-full text-left text-sm px-3 py-2 hover:bg-default-100">
                    {r.label}
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-center justify-between mt-2 gap-2">
              <p className="text-xs text-default-500 truncate">
                {point ? (
                  <>
                    {address || "Picked point"} ·{" "}
                    <a className="text-primary" href={mapsLink(point, name || undefined)} target="_blank" rel="noreferrer">
                      {point.latitude.toFixed(5)}, {point.longitude.toFixed(5)}
                    </a>
                  </>
                ) : (
                  "Not set yet."
                )}
              </p>
              <Button size="sm" variant="light" startContent={<FaLocationArrow size={11} />} onPress={hereNow} isDisabled={busy}>
                Where I am
              </Button>
            </div>
          </div>
          <Input label="Name" size="sm" value={name} onValueChange={setName} placeholder="e.g. Work, Target Mueller" />
          <div>
            <p className="text-xs text-default-500 mb-1">Kind</p>
            <div className="flex flex-wrap gap-1">
              {PLACE_KINDS.map((k) => (
                <Chip key={k} size="sm" variant={kind === k ? "solid" : "flat"} color={kind === k ? "primary" : "default"} className="cursor-pointer" onClick={() => setKind(kind === k ? null : k)}>
                  {PLACE_KIND_LABELS[k]}
                </Chip>
              ))}
            </div>
          </div>
          <div>
            <p className="text-xs text-default-500 mb-1">Size: how far around the point counts as being there</p>
            <div className="flex flex-wrap gap-1">
              {RADII.map((r) => (
                <Chip key={r} size="sm" variant={radius === r ? "solid" : "flat"} color={radius === r ? "primary" : "default"} className="cursor-pointer" onClick={() => setRadius(r)}>
                  {r} m
                </Chip>
              ))}
            </div>
          </div>
        </ModalBody>
        <ModalFooter className="justify-between">
          {place ? (
            <Button size="sm" color="danger" variant="light" startContent={<FaTrash />} onPress={remove}>
              Delete
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button size="sm" variant="flat" onPress={onClose}>
              Cancel
            </Button>
            <Button size="sm" color="primary" onPress={save} isLoading={busy}>
              {place ? "Save" : "Add"}
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function shiftDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

/** One person's day: the trail on a map, the places they arrived at / left, the distance. */
function TrailDayModal({ personId, name, day, onDay, onClose }: { personId: string | null; name: string; day: string | null; onDay: (day: string) => void; onClose: () => void }) {
  const [data, setData] = useState<OpOutput<"get_location_trail"> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!personId) return;
    let cancelled = false;
    setLoading(true);
    void callOp(client, "get_location_trail", { personName: personId, ...(day ? { day } : {}) }).then((r) => {
      if (cancelled) return;
      setLoading(false);
      if ("error" in r) setError(r.error);
      else {
        setError(null);
        setData(r.result);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [personId, day]);

  const shown = data?.personId === personId ? data : null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: shown?.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const current = shown?.day ?? day ?? today;
  const pins = (shown?.visits ?? [])
    .filter((v) => v.kind === "ENTER" && v.latitude != null && v.longitude != null)
    .map((v) => ({ latitude: v.latitude!, longitude: v.longitude!, label: `${v.placeName} · ${v.time}` }));

  return (
    <Modal isOpen={!!personId} onClose={onClose} size="3xl" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader className="flex items-center gap-2 pr-10">
          <span className="flex-1">{name || shown?.name || "Trail"}</span>
          <Button size="sm" isIconOnly variant="light" aria-label="Day before" onPress={() => onDay(shiftDay(current, -1))}>
            <FaChevronLeft />
          </Button>
          <input type="date" className="text-sm bg-transparent border border-default-200 rounded px-2 py-1" value={current} max={today} onChange={(e) => e.target.value && onDay(e.target.value)} />
          <Button size="sm" isIconOnly variant="light" aria-label="Day after" isDisabled={current >= today} onPress={() => onDay(shiftDay(current, 1))}>
            <FaChevronRight />
          </Button>
          {personId && <ShareLinkButton path={`/places?trail=${personId}&day=${current}`} />}
        </ModalHeader>
        <ModalBody className="gap-3 pb-5">
          {error && <p className="text-danger text-sm">{error}</p>}
          {loading && !shown ? (
            <Spinner />
          ) : shown ? (
            <>
              {shown.trailDays === 0 && <p className="text-sm text-default-500">{shown.name} doesn't keep a trail: only arrivals and departures are known.</p>}
              <iframe
                title="Trail map"
                sandbox="allow-scripts"
                className="w-full h-[420px] rounded-lg border border-default-200"
                srcDoc={trailMapHtml(shown.points, pins, shown.timeZone)}
              />
              <p className="text-xs text-default-500">
                {shown.points.length} position{shown.points.length === 1 ? "" : "s"} · {shown.km} km
              </p>
              {shown.visits.length > 0 ? (
                <ul className="text-sm divide-y divide-default-100">
                  {shown.visits.map((v) => (
                    <li key={`${v.at}-${v.kind}`} className="py-1.5 flex gap-3">
                      <span className="text-default-500 w-28 shrink-0">{v.time}</span>
                      <span>
                        {v.kind === "ENTER" ? "Arrived at" : "Left"} {v.placeName}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-default-400">No arrivals or departures this day.</p>
              )}
            </>
          ) : null}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
