// The Attachments list (web pages/attachments.tsx, phone more/attachments.tsx):
// what each homeAttachment hangs off (its parent's type, a readable name and
// the web page that shows it), the search and type filter, file sizes.
// Pure; the screens load the rows.

export const ATTACHMENT_PARENT_LABELS: Record<string, string> = {
  TRIP: "Trip",
  TRIP_LEG: "Trip Leg",
  RESERVATION: "Reservation",
  EVENT: "Event",
  TASK: "Task",
  VISIT: "Medical visit",
  LAB_RESULT: "Lab result",
  CARE_ITEM: "Care item",
  PREGNANCY: "Pregnancy",
  PERSON: "Person",
  PET: "Pet",
  PET_MEDICATION: "Pet medication",
  PET_VACCINE: "Pet vaccine",
};

/** A parent for display: its type, a name, and the web page that shows it (if any). */
export interface AttachmentParent {
  type: string;
  name: string;
  href?: string;
}

type Named = { id: string; name: string };

export interface AttachmentParentRows {
  trips: Named[];
  legs: Array<{ id: string; tripId: string; flightNumber?: string | null; airline?: string | null; mode?: string | null }>;
  reservations: Array<{ id: string; tripId: string; name: string }>;
  events: Array<{ id: string; title: string }>;
  tasks: Array<{ id: string; title: string }>;
  visits: Array<{ id: string; visitAt: string; title?: string | null; kind?: string | null }>;
  labs: Array<{ id: string; panel?: string | null; testName: string }>;
  careItems: Array<{ id: string; title: string }>;
  pregnancies: Array<{ id: string; personId: string }>;
  people: Named[];
  pets: Named[];
  petMeds: Array<{ id: string; petId: string; name: string }>;
  petVaccines: Array<{ id: string; petId: string; name: string }>;
}

/** parentId → what it is. */
export function attachmentParents(r: AttachmentParentRows): Record<string, AttachmentParent> {
  const map: Record<string, AttachmentParent> = {};
  const tripName = new Map(r.trips.map((t) => [t.id, t.name]));
  const personName = new Map(r.people.map((p) => [p.id, p.name]));
  const petName = new Map(r.pets.map((p) => [p.id, p.name]));

  for (const t of r.trips) map[t.id] = { type: "Trip", name: t.name, href: `/trips/${t.id}` };
  for (const l of r.legs) {
    const legLabel = [l.flightNumber, l.airline].filter(Boolean).join(" ") || l.mode || "Leg";
    map[l.id] = { type: "Trip Leg", name: `${tripName.get(l.tripId) ?? "Unknown trip"} — ${legLabel}`, href: `/trips/${l.tripId}` };
  }
  for (const x of r.reservations) map[x.id] = { type: "Reservation", name: `${tripName.get(x.tripId) ?? "Unknown trip"} — ${x.name}`, href: `/trips/${x.tripId}` };
  for (const e of r.events) map[e.id] = { type: "Event", name: e.title, href: `/calendar?event=${e.id}` };
  for (const t of r.tasks) map[t.id] = { type: "Task", name: t.title, href: `/tasks?task=${t.id}` };
  for (const v of r.visits) {
    const date = new Date(v.visitAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    const kind = v.kind ? v.kind.charAt(0) + v.kind.slice(1).toLowerCase().replace("_", " ") : "Visit";
    map[v.id] = { type: "Medical visit", name: `${v.title || kind} — ${date}`, href: "/health" };
  }
  for (const l of r.labs) map[l.id] = { type: "Lab result", name: l.panel || l.testName, href: "/health" };
  for (const c of r.careItems) map[c.id] = { type: "Care item", name: c.title, href: "/health" };
  for (const p of r.pregnancies) map[p.id] = { type: "Pregnancy", name: `${personName.get(p.personId) ?? ""} pregnancy`.trim(), href: "/health" };
  for (const p of r.people) map[p.id] = { type: "Person", name: p.name };
  for (const p of r.pets) map[p.id] = { type: "Pet", name: p.name };
  for (const m of r.petMeds) map[m.id] = { type: "Pet medication", name: `${petName.get(m.petId) ?? "Pet"} — ${m.name}` };
  for (const v of r.petVaccines) map[v.id] = { type: "Pet vaccine", name: `${petName.get(v.petId) ?? "Pet"} — ${v.name}` };
  return map;
}

export interface AttachmentLike {
  parentId: string;
  parentType?: string | null;
  filename: string;
  caption?: string | null;
  contentType?: string | null;
}

/** By parent type ("all" = any), then every word of the search in the file name, caption, type or parent. */
export function filterAttachments<A extends AttachmentLike>(rows: A[], f: { type?: string; q?: string }, parents: Record<string, AttachmentParent>): A[] {
  let out = rows;
  if (f.type && f.type !== "all") out = out.filter((a) => a.parentType === f.type);
  const q = (f.q ?? "").toLowerCase().trim();
  if (q) {
    out = out.filter((a) => {
      const p = parents[a.parentId];
      const hay = [a.filename, a.caption, a.contentType, p?.name, p?.type].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(q);
    });
  }
  return out;
}

/** "340 KB". */
export function formatFileSize(bytes: number | null | undefined): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
