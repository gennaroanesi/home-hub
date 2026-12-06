"use client";

// Health records + pregnancy tracker.
//
// Top: the active pregnancy (gestational age, due date) and its care
// timeline, seeded from lib/pregnancy.ts. Below: visits, lab results and
// providers for whichever household member is selected. Janet writes to
// the same tables (log_medical_visit, record_lab_results, …), so most
// data entry is expected to happen over WhatsApp — this page is for
// reviewing and correcting.

import React, { useEffect, useMemo, useState } from "react";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { useRouter } from "next/router";
import { Spinner, addToast } from "@heroui/react";
import { Button } from "@heroui/button";
import { Input, Textarea } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
} from "@heroui/modal";
import { FaCalendarCheck, FaHeartbeat, FaPen, FaPlus, FaTrash } from "react-icons/fa";

import DefaultLayout from "@/layouts/default";
import { DateInput } from "@/components/date-input";
import { ChecklistPanel } from "@/components/checklist-panel";
import { NotesSection } from "@/components/notes-section";
import { AttachmentSection } from "@/components/attachment-section";
import {
  HEALTH_TZ,
  LAB_FLAGS,
  LAB_FLAG_LABELS,
  PHONE_KINDS,
  PHONE_KIND_LABELS,
  VISIT_KINDS,
  VISIT_KIND_LABELS,
  archiveProvider,
  careEventRange,
  careItemDeletePrompt,
  careItemFormError,
  careStatusForEvent,
  linkableEventLabel,
  linkableEventWhen,
  loadLinkableEvents,
  type LinkableEvent,
  createLabResult,
  defaultHealthPersonId,
  deleteCareItem,
  deleteVisit,
  formatVisitDateTime,
  formatYmdShort,
  groupLabResults,
  labValueLabel,
  linkableCareItems,
  providerPhones,
  saveCareItem,
  saveProvider,
  saveVisit,
  setCareItemStatus,
  sortVisitsNewestFirst,
  visitDisplayTitle,
  visitVitalsSummary,
  type PhoneKind,
  type ProviderPhone,
} from "@/lib/health";
import { householdMembers } from "@/lib/household";
import { listAllPages } from "@/lib/list-all";
import {
  CARE_CATEGORIES,
  CARE_CATEGORY_LABELS,
  CARE_STATUSES,
  CARE_STATUS_LABELS,
  CARE_URGENCY_LABELS,
  DUE_DATE_SOURCE_LABELS,
  DUE_DATE_SOURCE_OPTIONS,
  PREGNANCY_STATUS_OPTIONS,
  careUrgency,
  createPregnancy,
  dueDateFromLmp,
  gestationalAge,
  isOpenCareStatus,
  lmpFromDueDate,
  sortCareItems,
  updatePregnancy,
  ymdInTimezone,
  type CareCategory,
  type CareStatus,
  type CareUrgency,
} from "@/lib/pregnancy";
import type { Schema } from "@/amplify/data/resource";
import { SearchSelect } from "@/components/search-select";
import { loginHref } from "@/lib/login-redirect";
import { useUrlState } from "@/components/use-url-state";
import { NotesField } from "@/components/notes-field";
import { NotesText } from "@/components/notes-field";

const client = generateClient<Schema>({ authMode: "userPool" });
const TZ = HEALTH_TZ;

type Person = Schema["homePerson"]["type"];
type Pregnancy = Schema["homePregnancy"]["type"];
type CareItem = Schema["homeCareItem"]["type"];
type Visit = Schema["homeMedicalVisit"]["type"];
type LabResult = Schema["homeLabResult"]["type"];
type Provider = Schema["homeHealthProvider"]["type"];

const URGENCY_STYLES: Record<CareUrgency, string> = {
  OVERDUE: "bg-danger-100 text-danger-700",
  DUE_NOW: "bg-warning-100 text-warning-700",
  SOON: "bg-primary-100 text-primary-700",
  LATER: "bg-default-100 text-default-500",
  BOOKED: "bg-success-100 text-success-700",
  CONFIRM: "bg-warning-100 text-warning-700",
  CLOSED: "bg-default-100 text-default-400",
};

const LAB_FLAG_STYLES: Record<string, string> = {
  HIGH: "text-danger-600",
  LOW: "text-danger-600",
  ABNORMAL: "text-danger-600",
  POSITIVE: "text-warning-600",
  PENDING: "text-default-400 italic",
};

const fmtDate = formatYmdShort;
const fmtDateTime = (iso: string) => formatVisitDateTime(iso, TZ);

// datetime-local wants "YYYY-MM-DDTHH:mm" in local time.
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ── Page ─────────────────────────────────────────────────────────────────

export default function HealthPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [people, setPeople] = useState<Person[]>([]);
  const [pregnancies, setPregnancies] = useState<Pregnancy[]>([]);
  const [careItems, setCareItems] = useState<CareItem[]>([]);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [labs, setLabs] = useState<LabResult[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  // Whose page this is lives in the URL (?person=…), so a refresh stays on them.
  const [personParam, setPersonId] = useUrlState("person");
  const [defaultPerson, setDefaultPerson] = useState("");
  const personId = personParam || defaultPerson;
  const [showClosedCare, setShowClosedCare] = useState(false);
  const [openLabFiles, setOpenLabFiles] = useState<string | null>(null);

  const [visitModalOpen, setVisitModalOpen] = useState(false);
  const [editingVisit, setEditingVisit] = useState<Visit | null>(null);
  const [labModalOpen, setLabModalOpen] = useState(false);
  const [labReportOpen, setLabReportOpen] = useState(false);
  const [providerModalOpen, setProviderModalOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<Provider | null>(null);
  const [pregnancyModalOpen, setPregnancyModalOpen] = useState(false);
  const [careModalOpen, setCareModalOpen] = useState(false);
  const [editingCare, setEditingCare] = useState<CareItem | null>(null);
  const [carePresetStatus, setCarePresetStatus] = useState<CareStatus | null>(null);

  const today = ymdInTimezone(TZ);

  useEffect(() => {
    (async () => {
      try {
        await getCurrentUser();
      } catch {
        router.push(loginHref());
        return;
      }
      await loadAll();
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function loadAll() {
    try {
      const [ppl, preg, care, vis, lab, prov] = await Promise.all([
        listAllPages<Person>(client.models.homePerson),
        listAllPages<Pregnancy>(client.models.homePregnancy),
        listAllPages<CareItem>(client.models.homeCareItem),
        listAllPages<Visit>(client.models.homeMedicalVisit),
        listAllPages<LabResult>(client.models.homeLabResult),
        listAllPages<Provider>(client.models.homeHealthProvider),
      ]);
      const household = householdMembers(ppl);
      setPeople(household.length > 0 ? household : ppl.filter((p) => p.active !== false));
      setPregnancies(preg);
      setCareItems(care);
      setVisits(vis);
      setLabs(lab);
      setProviders(prov.filter((p) => p.active !== false));
      // Default to whoever is pregnant, else the first person.
      setDefaultPerson(defaultHealthPersonId(preg, household, ppl));
    } catch (err) {
      console.error("Failed to load health data:", err);
    } finally {
      setLoading(false);
    }
  }

  const pregnancy = useMemo(
    () => pregnancies.find((p) => p.personId === personId && p.status === "ACTIVE") ?? null,
    [pregnancies, personId],
  );

  const pregnancyCare = useMemo(() => {
    if (!pregnancy) return [];
    return sortCareItems(careItems.filter((c) => c.pregnancyId === pregnancy.id));
  }, [careItems, pregnancy]);

  const personVisits = useMemo(
    () => sortVisitsNewestFirst(visits.filter((v) => v.personId === personId)),
    [visits, personId],
  );

  // Newest first, grouped by panel + collected date so a report reads as one block.
  const labGroups = useMemo(
    () => groupLabResults(labs.filter((l) => l.personId === personId)),
    [labs, personId],
  );

  async function updateCareStatus(item: CareItem, status: CareStatus) {
    // Scheduling or completing needs a real date — ask for it.
    if (status === "SCHEDULED" || status === "DONE") {
      setEditingCare(item);
      setCarePresetStatus(status);
      setCareModalOpen(true);
      return;
    }
    try {
      const data = (await setCareItemStatus(client, item.id, status)) as unknown as CareItem;
      setCareItems((prev) => prev.map((c) => (c.id === data.id ? data : c)));
    } catch (err: any) {
      addToast({ title: "Update failed", description: err?.message, color: "danger" });
    }
  }

  const providerName = (id: string | null | undefined) =>
    providers.find((p) => p.id === id)?.name ?? null;

  return (
    <DefaultLayout>
      <div className="max-w-5xl mx-auto px-4 py-10">
        <div className="flex items-center justify-between gap-2 mb-6">
          <div className="flex items-center gap-2">
            <FaHeartbeat className="text-default-500" />
            <h1 className="text-2xl font-bold">Health</h1>
          </div>
          {people.length > 1 && (
            <Select
              size="sm"
              aria-label="Person"
              selectedKeys={personId ? [personId] : []}
              onChange={(e) => e.target.value && setPersonId(e.target.value)}
              className="max-w-[180px]"
            >
              {people.map((p) => (
                <SelectItem key={p.id} textValue={p.name}>
                  {p.emoji ? `${p.emoji} ` : ""}
                  {p.name}
                </SelectItem>
              ))}
            </Select>
          )}
        </div>

        {loading ? (
          <div className="flex justify-center py-12">
            <Spinner label="Loading health records..." />
          </div>
        ) : (
          <>
            {/* ── Pregnancy ─────────────────────────────────────────── */}
            {pregnancy ? (
              <PregnancyHeader
                pregnancy={pregnancy}
                today={today}
                onEdit={() => setPregnancyModalOpen(true)}
              />
            ) : (
              personId && (
                <CreatePregnancy
                  personId={personId}
                  onCreated={loadAll}
                />
              )
            )}

            {pregnancy && (
              <section className="mb-10">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-lg font-semibold">Care timeline</h2>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowClosedCare((v) => !v)}
                      className="px-3 py-1 rounded-full text-xs bg-default-100 text-default-600"
                    >
                      {showClosedCare ? "Hide done" : "Show all"}
                    </button>
                    <Button
                      size="sm"
                      variant="flat"
                      startContent={<FaPlus size={11} />}
                      onPress={() => {
                        setEditingCare(null);
                        setCarePresetStatus(null);
                        setCareModalOpen(true);
                      }}
                    >
                      Item
                    </Button>
                  </div>
                </div>
                <div className="space-y-2">
                  {pregnancyCare
                    .filter((c) => showClosedCare || isOpenCareStatus(c.status))
                    .map((c) => {
                      const urgency = careUrgency(
                        { status: c.status, windowStart: c.windowStart, windowEnd: c.windowEnd, scheduledAt: c.scheduledAt },
                        today,
                      );
                      const booked = c.status === "SCHEDULED" && c.scheduledAt;
                      const done = c.status === "DONE" && c.completedAt;
                      const closed = urgency === "CLOSED";
                      return (
                        <div
                          key={c.id}
                          className={`border border-default-200 rounded-md p-3 bg-default-50 ${closed ? "opacity-60" : ""}`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <button
                              type="button"
                              className="min-w-0 text-left flex-1 group"
                              onClick={() => {
                                setEditingCare(c);
                                setCarePresetStatus(null);
                                setCareModalOpen(true);
                              }}
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span className={`text-sm font-medium group-hover:text-primary ${closed ? "line-through" : ""}`}>
                                  {c.title}
                                </span>
                                <FaPen size={9} className="text-default-300 group-hover:text-primary" />
                                {c.optional && (
                                  <span className="text-[10px] uppercase tracking-wide text-default-400">optional</span>
                                )}
                                {!closed && (
                                  <span className={`px-2 py-0.5 rounded-full text-[11px] ${URGENCY_STYLES[urgency]}`}>
                                    {CARE_URGENCY_LABELS[urgency]}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-default-500 mt-0.5">
                                {c.category ? `${CARE_CATEGORY_LABELS[c.category as CareCategory]} · ` : ""}
                                {booked ? (
                                  <span className="text-foreground font-medium">{fmtDateTime(c.scheduledAt!)}</span>
                                ) : done ? (
                                  <span className="text-foreground">Done {fmtDate(c.completedAt)}</span>
                                ) : (
                                  <>
                                    {fmtDate(c.windowStart)} – {fmtDate(c.windowEnd)}
                                  </>
                                )}
                                {(booked || done) && (
                                  <span className="text-default-400">
                                    {" "}
                                    · window {fmtDate(c.windowStart)} – {fmtDate(c.windowEnd)}
                                  </span>
                                )}
                                {(c.visitId || c.eventId) && (
                                  <span title={c.visitId ? "Linked visit (on the calendar)" : "Linked calendar event"} className="inline-block ml-1 align-middle text-default-400">
                                    <FaCalendarCheck size={10} />
                                  </span>
                                )}
                              </p>
                              <NotesText content={c.notes} clamp className="text-xs mt-1" />
                            </button>
                            <Select
                              size="sm"
                              aria-label="Status"
                              selectedKeys={c.status ? [c.status] : []}
                              onChange={(e) => e.target.value && updateCareStatus(c, e.target.value as CareStatus)}
                              className="w-[130px] shrink-0"
                            >
                              {CARE_STATUSES.map((s) => (
                                <SelectItem key={s} textValue={CARE_STATUS_LABELS[s]}>
                                  {CARE_STATUS_LABELS[s]}
                                </SelectItem>
                              ))}
                            </Select>
                          </div>
                        </div>
                      );
                    })}
                </div>
              </section>
            )}

            {pregnancy && (
              <section className="mb-10">
                <h2 className="text-lg font-semibold mb-1">Scans &amp; media</h2>
                <p className="text-xs text-default-400 mb-3">
                  Everything attached to this pregnancy, its visits and its timeline items. New uploads here go on the pregnancy itself — attach to a visit to keep it with that appointment.
                </p>
                <AttachmentSection
                  // Remount (re-fetch) when a visit/care modal closes — it may have added files.
                  key={visitModalOpen || careModalOpen ? "modal-open" : "modal-closed"}
                  parentType="PREGNANCY"
                  parentId={pregnancy.id}
                  alsoListParentIds={[
                    ...pregnancyCare.map((c) => c.id),
                    ...visits.filter((v) => v.pregnancyId === pregnancy.id).map((v) => v.id),
                  ]}
                />
              </section>
            )}

            {pregnancy && (
              <section className="mb-10">
                <h2 className="text-lg font-semibold mb-3">Checklists</h2>
                <ChecklistPanel entityType="PREGNANCY" entityId={pregnancy.id} />
              </section>
            )}

            {/* ── Visits ────────────────────────────────────────────── */}
            <section className="mb-10">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-semibold">Visits</h2>
                <Button
                  size="sm"
                  variant="flat"
                  startContent={<FaPlus size={11} />}
                  onPress={() => {
                    setEditingVisit(null);
                    setVisitModalOpen(true);
                  }}
                >
                  Visit
                </Button>
              </div>
              {personVisits.length === 0 ? (
                <p className="text-default-400 text-sm">
                  No visits yet. Add one here, or tell Janet about an appointment.
                </p>
              ) : (
                <div className="space-y-2">
                  {personVisits.map((v) => {
                    const preg = pregnancies.find((p) => p.id === v.pregnancyId);
                    const ga = preg
                      ? gestationalAge(preg.dueDate, ymdInTimezone(TZ, new Date(v.visitAt))).label
                      : null;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => {
                          setEditingVisit(v);
                          setVisitModalOpen(true);
                        }}
                        className="w-full text-left border border-default-200 rounded-md p-3 bg-default-50 hover:bg-default-100"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium">
                            {visitDisplayTitle(v)}
                          </span>
                          {v.status === "PLANNED" && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-primary-100 text-primary-700">Planned</span>
                          )}
                          {v.status === "CANCELLED" && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-default-100 text-default-500">Cancelled</span>
                          )}
                          {v.eventId && (
                            <span title="On the calendar" className="text-default-400">
                              <FaCalendarCheck size={11} />
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-default-500 mt-0.5">
                          {fmtDateTime(v.visitAt)}
                          {ga ? ` · ${ga}` : ""}
                          {providerName(v.providerId) ? ` · ${providerName(v.providerId)}` : ""}
                        </p>
                        {visitVitalsSummary(v) && (
                          <p className="text-xs text-default-600 mt-1">{visitVitalsSummary(v)}</p>
                        )}
                        {v.status === "PLANNED" && v.questions && (
                          <p className="text-xs text-default-500 mt-1 whitespace-pre-line">
                            {v.questions}
                          </p>
                        )}
                        {v.status !== "PLANNED" && v.notes && (
                          <NotesText content={v.notes} clamp className="text-xs mt-1" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* ── Lab results ──────────────────────────────────────── */}
            <section className="mb-10">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-semibold">Lab results</h2>
                <div className="flex items-center gap-2">
                <Button size="sm" variant="flat" color="primary" onPress={() => setLabReportOpen(true)}>
                  Read a report
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  startContent={<FaPlus size={11} />}
                  onPress={() => setLabModalOpen(true)}
                >
                  Result
                </Button>
                </div>
              </div>
              {labGroups.length === 0 ? (
                <p className="text-default-400 text-sm">
                  No results yet. Use Read a report (a PDF or photo of the lab report), or send it to Janet, and each value is logged.
                </p>
              ) : (
                <div className="space-y-4">
                  {labGroups.map((g) => {
                    const groupKey = g.key;
                    const filesOpen = openLabFiles === groupKey;
                    return (
                    <div key={groupKey} className="border border-default-200 rounded-md bg-default-50">
                      <div className="px-3 py-2 border-b border-default-200 flex items-center justify-between gap-2 text-sm">
                        <span className="font-medium">{g.label}</span>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => setOpenLabFiles(filesOpen ? null : groupKey)}
                            className="text-xs text-primary"
                          >
                            {filesOpen ? "Hide files" : "Files"}
                          </button>
                          <span className="text-default-500 text-xs">{fmtDate(g.date)}</span>
                        </div>
                      </div>
                      {filesOpen && (
                        <div className="px-3 py-2 border-b border-default-200">
                          {/* Report files hang off the panel's first row; list any row's. */}
                          <AttachmentSection
                            parentType="LAB_RESULT"
                            parentId={g.rows[0].id}
                            alsoListParentIds={g.rows.map((r) => r.id)}
                          />
                        </div>
                      )}
                      <table className="w-full text-sm">
                        <tbody>
                          {g.rows.map((r) => (
                            <tr key={r.id} className="border-b border-default-100 last:border-0">
                              <td className="px-3 py-1.5">{r.testName}</td>
                              <td className={`px-3 py-1.5 text-right ${LAB_FLAG_STYLES[r.flag ?? ""] ?? ""}`}>
                                {labValueLabel(r)}
                              </td>
                              <td className="px-3 py-1.5 text-right text-xs text-default-400 hidden sm:table-cell">
                                {r.referenceRange ?? ""}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* ── Providers ────────────────────────────────────────── */}
            <section>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-semibold">Providers</h2>
                <Button
                  size="sm"
                  variant="flat"
                  startContent={<FaPlus size={11} />}
                  onPress={() => {
                    setEditingProvider(null);
                    setProviderModalOpen(true);
                  }}
                >
                  Provider
                </Button>
              </div>
              {providers.length === 0 ? (
                <p className="text-default-400 text-sm">No providers yet.</p>
              ) : (
                <div className="space-y-2">
                  {providers.map((p) => (
                    <div
                      key={p.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        setEditingProvider(p);
                        setProviderModalOpen(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          setEditingProvider(p);
                          setProviderModalOpen(true);
                        }
                      }}
                      className="border border-default-200 rounded-md p-3 bg-default-50 text-sm cursor-pointer hover:bg-default-100"
                    >
                      <div className="font-medium">
                        {p.name}
                        {p.specialty && <span className="text-default-500 font-normal"> · {p.specialty}</span>}
                      </div>
                      <div className="text-xs text-default-500 mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">
                        {p.practice && <span>{p.practice}</span>}
                        {providerPhones(p).map((ph, i) => (
                          <a
                            key={i}
                            href={`tel:${ph.number}`}
                            onClick={(e) => e.stopPropagation()}
                            className="text-primary"
                          >
                            <span className="text-default-400">
                              {ph.label || (ph.kind ? PHONE_KIND_LABELS[ph.kind] : "Phone")}:
                            </span>{" "}
                            {ph.number}
                          </a>
                        ))}
                        {p.portalUrl && (
                          <a
                            href={p.portalUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="text-primary"
                          >
                            Patient portal
                          </a>
                        )}
                      </div>
                      {p.address && <p className="text-xs text-default-400 mt-0.5">{p.address}</p>}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      <VisitModal
        isOpen={visitModalOpen}
        onOpenChange={setVisitModalOpen}
        editing={editingVisit}
        personId={personId}
        pregnancyId={pregnancy?.id ?? null}
        providers={providers}
        careItems={pregnancyCare}
        onSaved={loadAll}
      />
      <LabModal
        isOpen={labModalOpen}
        onOpenChange={setLabModalOpen}
        personId={personId}
        onSaved={loadAll}
      />
      <LabReportModal
        isOpen={labReportOpen}
        onOpenChange={setLabReportOpen}
        personId={personId}
        careItems={pregnancyCare}
        onSaved={loadAll}
      />
      <ProviderModal
        isOpen={providerModalOpen}
        onOpenChange={setProviderModalOpen}
        editing={editingProvider}
        personId={personId}
        onSaved={loadAll}
      />
      {pregnancy && (
        <PregnancyModal
          isOpen={pregnancyModalOpen}
          onOpenChange={setPregnancyModalOpen}
          pregnancy={pregnancy}
          providers={providers}
          onSaved={loadAll}
        />
      )}
      {pregnancy && (
        <CareItemModal
          isOpen={careModalOpen}
          onOpenChange={setCareModalOpen}
          editing={editingCare}
          presetStatus={carePresetStatus}
          pregnancyId={pregnancy.id}
          personId={pregnancy.personId}
          today={today}
          onSaved={loadAll}
        />
      )}
    </DefaultLayout>
  );
}

// ── Pregnancy header ─────────────────────────────────────────────────────

function PregnancyHeader({
  pregnancy,
  today,
  onEdit,
}: {
  pregnancy: Pregnancy;
  today: string;
  onEdit: () => void;
}) {
  const ga = gestationalAge(pregnancy.dueDate, today);
  const pct = Math.min(100, Math.max(0, (ga.days / 280) * 100));
  return (
    <section className="mb-8 border border-default-200 rounded-md p-4 bg-default-50">
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <p className="text-3xl font-bold">{ga.label}</p>
          <p className="text-sm text-default-500">
            Trimester {ga.trimester} · {ga.daysToGo >= 0 ? `${ga.daysToGo} days to go` : `${-ga.daysToGo} days past due`}
          </p>
        </div>
        <div className="text-right text-sm">
          <p className="text-default-500 flex items-center justify-end gap-1">
            Due
            <Button isIconOnly size="sm" variant="light" aria-label="Edit pregnancy" onPress={onEdit} className="min-w-6 w-6 h-6">
              <FaPen size={10} />
            </Button>
          </p>
          <p className="font-medium">
            {new Date(`${pregnancy.dueDate}T12:00:00Z`).toLocaleDateString("en-US", {
              timeZone: "UTC",
              month: "long",
              day: "numeric",
              year: "numeric",
            })}
          </p>
          {pregnancy.dueDateSource && (
            <p className="text-xs text-default-400">
              {DUE_DATE_SOURCE_LABELS[pregnancy.dueDateSource] ?? pregnancy.dueDateSource.toLowerCase()}
            </p>
          )}
        </div>
      </div>
      <div className="mt-4 h-2 rounded-full bg-default-200 overflow-hidden">
        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-default-400">
        <span>0</span>
        <span>14w</span>
        <span>28w</span>
        <span>40w</span>
      </div>
    </section>
  );
}

// ── Create pregnancy ─────────────────────────────────────────────────────

function CreatePregnancy({ personId, onCreated }: { personId: string; onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [lmp, setLmp] = useState("");
  const [due, setDue] = useState("");
  const [saving, setSaving] = useState(false);

  const effectiveDue = due || (lmp ? dueDateFromLmp(lmp) : "");

  async function create() {
    if (!effectiveDue) return;
    setSaving(true);
    try {
      const { failed } = await createPregnancy(client, { personId, lmp, due });
      addToast(
        failed > 0
          ? { title: "Pregnancy added", description: `${failed} timeline item(s) failed to save — add them by hand.`, color: "warning" }
          : { title: "Pregnancy added", color: "success" },
      );
      onCreated();
    } catch (err: any) {
      addToast({ title: "Save failed", description: err?.message ?? String(err), color: "danger" });
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <div className="mb-8">
        <Button size="sm" variant="light" onPress={() => setOpen(true)}>
          Track a pregnancy
        </Button>
      </div>
    );
  }
  return (
    <section className="mb-8 border border-default-200 rounded-md p-4 bg-default-50 space-y-3">
      <p className="text-sm font-medium">Track a pregnancy</p>
      <div className="flex flex-col sm:flex-row gap-2">
        <DateInput size="sm" label="First day of last period" value={lmp} onChange={setLmp} />
        <DateInput size="sm" label="…or due date" value={due} onChange={setDue} />
      </div>
      {effectiveDue && (
        <p className="text-xs text-default-500">
          Due {fmtDate(effectiveDue)} · currently {gestationalAge(effectiveDue, ymdInTimezone(TZ)).label}
        </p>
      )}
      <div className="flex gap-2">
        <Button size="sm" color="primary" variant="flat" isDisabled={!effectiveDue} isLoading={saving} onPress={create}>
          Create
        </Button>
        <Button size="sm" variant="light" onPress={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

// ── Visit modal ──────────────────────────────────────────────────────────

function VisitModal({
  isOpen,
  onOpenChange,
  editing,
  personId,
  pregnancyId,
  providers,
  careItems,
  onSaved,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  editing: Visit | null;
  personId: string;
  pregnancyId: string | null;
  providers: Provider[];
  careItems: CareItem[];
  onSaved: () => void;
}) {
  const [visitAt, setVisitAt] = useState("");
  const [kind, setKind] = useState<string>("PRENATAL");
  const [status, setStatus] = useState<string>("PLANNED");
  const [title, setTitle] = useState("");
  const [providerId, setProviderId] = useState("");
  const [careItemId, setCareItemId] = useState("");
  const [questions, setQuestions] = useState("");
  const [notes, setNotes] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [weight, setWeight] = useState("");
  const [bpSys, setBpSys] = useState("");
  const [bpDia, setBpDia] = useState("");
  const [fhr, setFhr] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setVisitAt(toLocalInput(editing?.visitAt));
    setKind(editing?.kind ?? "PRENATAL");
    setStatus(editing?.status ?? "PLANNED");
    setTitle(editing?.title ?? "");
    setProviderId(editing?.providerId ?? "");
    setCareItemId(editing?.careItemId ?? "");
    setQuestions(editing?.questions ?? "");
    setNotes(editing?.notes ?? "");
    setFollowUp(editing?.followUp ?? "");
    setWeight(editing?.weightLb != null ? String(editing.weightLb) : "");
    setBpSys(editing?.bpSystolic != null ? String(editing.bpSystolic) : "");
    setBpDia(editing?.bpDiastolic != null ? String(editing.bpDiastolic) : "");
    setFhr(editing?.fetalHeartRate != null ? String(editing.fetalHeartRate) : "");
  }, [isOpen, editing]);

  // Open items, plus whatever this visit is already linked to.
  const linkableCare = linkableCareItems(careItems, editing?.careItemId);

  async function save(onClose: () => void) {
    if (!visitAt) {
      addToast({ title: "Pick a date and time", color: "warning" });
      return;
    }
    setSaving(true);
    try {
      // Saves the visit, then keeps the calendar event (and timeline item)
      // in step. A sync failure is a warning, not a lost edit.
      const provider = providers.find((p) => p.id === providerId);
      const { eventId, syncError } = await saveVisit(client, {
        visitId: editing?.id,
        personId,
        pregnancyId,
        values: {
          visitAt: new Date(visitAt).toISOString(),
          kind,
          status,
          title,
          providerId,
          questions,
          notes,
          followUp,
          weight,
          bpSystolic: bpSys,
          bpDiastolic: bpDia,
          fetalHeartRate: fhr,
        },
        careItemId,
        provider,
      });
      if (syncError) {
        addToast({
          title: "Visit saved, but the calendar didn't update",
          description: syncError,
          color: "warning",
        });
      } else {
        addToast({
          title: editing ? "Visit updated" : "Visit added",
          description: eventId ? "Calendar updated." : status === "CANCELLED" ? "Removed from the calendar." : undefined,
          color: "success",
        });
      }
      onClose();
      onSaved();
    } catch (err: any) {
      addToast({ title: "Save failed", description: err?.message ?? String(err), color: "danger" });
    } finally {
      setSaving(false);
    }
  }

  async function remove(onClose: () => void) {
    if (!editing || !confirm("Delete this visit? Its calendar event and notes are deleted too.")) return;
    try {
      await deleteVisit(client, editing);
      onClose();
      onSaved();
    } catch (err: any) {
      addToast({ title: "Delete failed", description: err?.message ?? String(err), color: "danger" });
    }
  }

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="2xl" scrollBehavior="inside">
      <ModalContent>
        {(onClose) => (
          <>
            <ModalHeader>{editing ? "Edit visit" : "New visit"}</ModalHeader>
            <ModalBody>
              <div className="flex flex-col sm:flex-row gap-2">
                <Input
                  type="datetime-local"
                  label="When"
                  placeholder=" "
                  value={visitAt}
                  onValueChange={setVisitAt}
                  isRequired
                />
                <Select
                  label="Status"
                  selectedKeys={[status]}
                  onChange={(e) => e.target.value && setStatus(e.target.value)}
                >
                  <SelectItem key="PLANNED">Planned</SelectItem>
                  <SelectItem key="COMPLETED">Completed</SelectItem>
                  <SelectItem key="CANCELLED">Cancelled</SelectItem>
                </Select>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <Select
                  label="Kind"
                  selectedKeys={[kind]}
                  onChange={(e) => e.target.value && setKind(e.target.value)}
                >
                  {VISIT_KINDS.map((k) => (
                    <SelectItem key={k}>{VISIT_KIND_LABELS[k]}</SelectItem>
                  ))}
                </Select>
                <SearchSelect
                  label="Provider"
                  value={providerId}
                  onChange={(v) => setProviderId(v)}
                  isDisabled={providers.length === 0}
                  options={providers.map((p) => ({ key: p.id, label: p.name }))}
                />
              </div>
              <Input label="Title" placeholder="Intake visit, dating ultrasound…" value={title} onValueChange={setTitle} />
              {linkableCare.length > 0 && (
                <SearchSelect
                  label="Timeline item this covers"
                  placeholder="None"
                  value={careItemId}
                  onChange={(v) => setCareItemId(v)}
                  description="Marks it scheduled (planned visit) or done (completed visit)."
                  options={linkableCare.map((c) => ({ key: c.id, label: c.title }))}
                />
              )}
              <p className="text-xs text-default-400 -mt-1">
                {status === "CANCELLED"
                  ? "Cancelled visits are taken off the calendar."
                  : editing?.eventId
                    ? "On the calendar — changes here update the event."
                    : "Saving adds this visit to the calendar."}
              </p>
              <Textarea
                label="Questions to ask"
                placeholder="- Is it OK to keep flying?"
                value={questions}
                onValueChange={setQuestions}
                minRows={2}
              />
              {status === "COMPLETED" && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <Input label="Weight (lb)" inputMode="decimal" value={weight} onValueChange={setWeight} />
                    <Input label="BP systolic" inputMode="numeric" value={bpSys} onValueChange={setBpSys} />
                    <Input label="BP diastolic" inputMode="numeric" value={bpDia} onValueChange={setBpDia} />
                    <Input label="Fetal HR" inputMode="numeric" value={fhr} onValueChange={setFhr} />
                  </div>
                  <Textarea label="Visit summary" value={notes} onValueChange={setNotes} minRows={3} />
                  <Textarea label="Follow-up" value={followUp} onValueChange={setFollowUp} minRows={1} />
                </>
              )}
              {editing ? (
                <>
                  <div className="pt-2 border-t border-default-200">
                    <h3 className="text-sm font-semibold mb-2">Files</h3>
                    <AttachmentSection parentType="VISIT" parentId={editing.id} />
                    <p className="text-[11px] text-default-400 mt-1">
                      Ultrasound stills and clips, recordings, reports — images, PDF, video, audio.
                    </p>
                  </div>
                  <div className="pt-2 border-t border-default-200">
                    <NotesSection parentType="VISIT" parentId={editing.id} />
                  </div>
                </>
              ) : (
                <p className="text-xs text-default-400">Save the visit to attach files and notes.</p>
              )}
            </ModalBody>
            <ModalFooter>
              {editing && (
                <Button variant="light" color="danger" className="mr-auto" onPress={() => remove(onClose)}>
                  Delete
                </Button>
              )}
              <Button variant="light" onPress={onClose}>
                Cancel
              </Button>
              <Button color="primary" isLoading={saving} onPress={() => save(onClose)}>
                Save
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

// ── Read a lab report (upload → Claude reads every value) ───────────────

function LabReportModal({
  isOpen,
  onOpenChange,
  personId,
  careItems,
  onSaved,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  personId: string;
  careItems: CareItem[];
  onSaved: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [careItemId, setCareItemId] = useState("");
  const [stage, setStage] = useState<"idle" | "uploading" | "reading">("idle");
  const [done, setDone] = useState<{ lines: string[]; panel: string | null; careItemStatus: string | null } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setFile(null);
    setCareItemId("");
    setStage("idle");
    setDone(null);
  }, [isOpen]);

  const labItems = linkableCareItems(careItems).filter((c) => ["LAB", "SCREENING", "IMAGING"].includes(c.category ?? ""));

  async function read() {
    if (!file) return;
    const contentType = file.type === "image/jpg" ? "image/jpeg" : file.type;
    if (!LAB_REPORT_TYPES.includes(contentType)) {
      addToast({ title: "Send a PDF, JPEG, PNG or WebP", description: contentType.includes("heic") ? "HEIC photos can't be read; export it as JPEG." : undefined, color: "warning" });
      return;
    }
    try {
      setStage("uploading");
      const presign = await fetch("/api/attachments/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentType: "PERSON", parentId: personId, filename: file.name, contentType, sizeBytes: file.size }),
      });
      if (!presign.ok) throw new Error((await presign.json().catch(() => ({})))?.error ?? "Couldn't start the upload");
      const { uploadUrl, s3Key, contentType: signedType } = await presign.json();
      const put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": signedType ?? contentType }, body: file });
      if (!put.ok) throw new Error(`Upload failed (${put.status})`);

      setStage("reading");
      const res = await client.mutations.readLabReport({
        personId,
        s3Key,
        filename: file.name,
        contentType: signedType ?? contentType,
        careItemId: careItemId || null,
      });
      let data: any = res.data;
      while (typeof data === "string") data = JSON.parse(data);
      if (res.errors?.length) throw new Error(res.errors[0].message);
      if (!data || data.error) throw new Error(data?.error ?? "No answer");
      setDone({ lines: data.lines ?? [], panel: data.panel ?? null, careItemStatus: data.careItemStatus ?? null });
      onSaved();
    } catch (err: any) {
      const msg = err?.message ?? String(err);
      addToast({
        title: "Couldn't read the report",
        description: /timed? ?out|timeout/i.test(msg) ? "It's taking longer than usual. The results may still appear here in a minute; refresh before trying again." : msg,
        color: "danger",
      });
    } finally {
      setStage("idle");
    }
  }

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="lg" scrollBehavior="inside">
      <ModalContent>
        {(onClose) => (
          <>
            <ModalHeader>Read a lab report</ModalHeader>
            <ModalBody>
              {done ? (
                <div className="space-y-2">
                  <p className="text-sm">
                    Saved {done.lines.length} result{done.lines.length === 1 ? "" : "s"}
                    {done.panel ? ` (${done.panel})` : ""}. The report is in the panel&apos;s Files.
                    {done.careItemStatus === "DONE" ? " The timeline item is marked done." : done.careItemStatus === "SCHEDULED" ? " Some results are still pending." : ""}
                  </p>
                  <ul className="text-sm space-y-0.5">
                    {done.lines.map((l, i) => (
                      <li key={i}>{l}</li>
                    ))}
                  </ul>
                  <p className="text-xs text-default-400">Check them against the report; fix any row from its panel.</p>
                </div>
              ) : (
                <>
                  <p className="text-sm text-default-500">
                    A PDF or photo of the report. Every value on it is saved as a result (pending ones too, filled in when the next report comes),
                    and the file is kept with them.
                  </p>
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png,image/webp"
                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                    className="text-sm"
                  />
                  {labItems.length > 0 && (
                    <Select
                      label="Timeline item it covers (optional)"
                      selectedKeys={careItemId ? [careItemId] : []}
                      onChange={(e) => setCareItemId(e.target.value)}
                    >
                      {labItems.map((c) => (
                        <SelectItem key={c.id}>{c.title}</SelectItem>
                      ))}
                    </Select>
                  )}
                  {stage !== "idle" && (
                    <p className="text-sm text-default-500 flex items-center gap-2">
                      <Spinner size="sm" /> {stage === "uploading" ? "Uploading…" : "Reading the report (up to half a minute)…"}
                    </p>
                  )}
                </>
              )}
            </ModalBody>
            <ModalFooter>
              {done ? (
                <Button color="primary" onPress={onClose}>
                  Done
                </Button>
              ) : (
                <>
                  <Button variant="light" onPress={onClose} isDisabled={stage !== "idle"}>
                    Cancel
                  </Button>
                  <Button color="primary" isDisabled={!file} isLoading={stage !== "idle"} onPress={() => void read()}>
                    Read it
                  </Button>
                </>
              )}
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

const LAB_REPORT_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

// ── Lab result modal (single row; bulk entry goes through Janet) ─────────

function LabModal({
  isOpen,
  onOpenChange,
  personId,
  onSaved,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  personId: string;
  onSaved: () => void;
}) {
  const [testName, setTestName] = useState("");
  const [value, setValue] = useState("");
  const [unit, setUnit] = useState("");
  const [range, setRange] = useState("");
  const [flag, setFlag] = useState("");
  const [panel, setPanel] = useState("");
  const [collectedAt, setCollectedAt] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setTestName("");
    setValue("");
    setUnit("");
    setRange("");
    setFlag("");
    setPanel("");
    setCollectedAt(ymdInTimezone(TZ));
  }, [isOpen]);

  async function save(onClose: () => void) {
    if (!testName.trim()) return;
    setSaving(true);
    try {
      await createLabResult(client, {
        personId,
        testName,
        value,
        unit,
        referenceRange: range,
        flag,
        panel,
        collectedAt,
      });
      onClose();
      onSaved();
    } catch (err: any) {
      addToast({ title: "Save failed", description: err?.message ?? String(err), color: "danger" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="lg">
      <ModalContent>
        {(onClose) => (
          <>
            <ModalHeader>New lab result</ModalHeader>
            <ModalBody>
              <Input label="Test" placeholder="Hemoglobin" value={testName} onValueChange={setTestName} isRequired />
              <div className="grid grid-cols-2 gap-2">
                <Input label="Value" placeholder="11.8" value={value} onValueChange={setValue} />
                <Input label="Unit" placeholder="g/dL" value={unit} onValueChange={setUnit} />
                <Input label="Reference range" placeholder="11.1–15.9" value={range} onValueChange={setRange} />
                <Select label="Flag" selectedKeys={flag ? [flag] : []} onChange={(e) => setFlag(e.target.value)}>
                  {LAB_FLAGS.map((f) => (
                    <SelectItem key={f}>{LAB_FLAG_LABELS[f]}</SelectItem>
                  ))}
                </Select>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <Input label="Panel" placeholder="First-trimester labs" value={panel} onValueChange={setPanel} />
                <DateInput label="Collected" value={collectedAt} onChange={setCollectedAt} />
              </div>
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={onClose}>
                Cancel
              </Button>
              <Button color="primary" isDisabled={!testName.trim()} isLoading={saving} onPress={() => save(onClose)}>
                Save
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

// ── Provider modal ───────────────────────────────────────────────────────

function ProviderModal({
  isOpen,
  onOpenChange,
  editing,
  personId,
  onSaved,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  editing: Provider | null;
  personId: string;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [practice, setPractice] = useState("");
  const [phones, setPhones] = useState<ProviderPhone[]>([]);
  const [address, setAddress] = useState("");
  const [portalUrl, setPortalUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName(editing?.name ?? "");
    setSpecialty(editing?.specialty ?? "");
    setPractice(editing?.practice ?? "");
    // Folds a legacy single `phone` in as the first (clinic) number.
    const existing = editing ? providerPhones(editing) : [];
    setPhones(existing.length > 0 ? existing.map((p) => ({ ...p })) : [{ kind: "CLINIC", number: "", label: "" }]);
    setAddress(editing?.address ?? "");
    setPortalUrl(editing?.portalUrl ?? "");
    setNotes(editing?.notes ?? "");
  }, [isOpen, editing]);

  function updatePhone(i: number, patch: Partial<ProviderPhone>) {
    setPhones((prev) => prev.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  }

  async function save(onClose: () => void) {
    if (!name.trim()) return;
    setSaving(true);
    try {
      await saveProvider(client, {
        providerId: editing?.id,
        personId,
        values: { name, specialty, practice, phones, address, portalUrl, notes },
      });
      onClose();
      onSaved();
    } catch (err: any) {
      addToast({ title: "Save failed", description: err?.message ?? String(err), color: "danger" });
    } finally {
      setSaving(false);
    }
  }

  // Soft delete, like the agent: visits keep pointing at the row.
  async function archive(onClose: () => void) {
    if (!editing || !confirm(`Archive ${editing.name}? Past visits keep the link.`)) return;
    try {
      await archiveProvider(client, editing.id);
    } catch (err: any) {
      addToast({ title: "Archive failed", description: err?.message ?? String(err), color: "danger" });
      return;
    }
    onClose();
    onSaved();
  }

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="2xl" scrollBehavior="inside">
      <ModalContent>
        {(onClose) => (
          <>
            <ModalHeader>{editing ? "Edit provider" : "New provider"}</ModalHeader>
            <ModalBody>
              <Input label="Name" placeholder="Dr. Smith" value={name} onValueChange={setName} isRequired />
              <div className="grid grid-cols-2 gap-2">
                <Input label="Specialty" placeholder="OB/GYN" value={specialty} onValueChange={setSpecialty} />
                <Input label="Practice" value={practice} onValueChange={setPractice} />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">Phone numbers</p>
                  <Button
                    size="sm"
                    variant="light"
                    startContent={<FaPlus size={10} />}
                    onPress={() => setPhones((prev) => [...prev, { kind: "OTHER", number: "", label: "" }])}
                  >
                    Number
                  </Button>
                </div>
                {phones.map((ph, i) => (
                  <div key={i} className="flex flex-col sm:flex-row gap-2 sm:items-center">
                    <Select
                      size="sm"
                      aria-label="Type"
                      selectedKeys={ph.kind ? [ph.kind] : []}
                      onChange={(e) => e.target.value && updatePhone(i, { kind: e.target.value as PhoneKind })}
                      className="sm:max-w-[160px]"
                    >
                      {PHONE_KINDS.map((k) => (
                        <SelectItem key={k}>{PHONE_KIND_LABELS[k]}</SelectItem>
                      ))}
                    </Select>
                    <Input
                      size="sm"
                      type="tel"
                      aria-label="Number"
                      placeholder="(512) 555-0100"
                      value={ph.number}
                      onValueChange={(v) => updatePhone(i, { number: v })}
                    />
                    <Input
                      size="sm"
                      aria-label="Label"
                      placeholder="Label (optional)"
                      value={ph.label ?? ""}
                      onValueChange={(v) => updatePhone(i, { label: v })}
                    />
                    <Button
                      isIconOnly
                      size="sm"
                      variant="light"
                      aria-label="Remove number"
                      onPress={() => setPhones((prev) => prev.filter((_, j) => j !== i))}
                    >
                      <FaTrash size={11} />
                    </Button>
                  </div>
                ))}
              </div>

              <Input label="Address" value={address} onValueChange={setAddress} />
              <Input label="Portal URL" type="url" value={portalUrl} onValueChange={setPortalUrl} />
              <Textarea
                label="About"
                placeholder="Short summary — office hours, who to ask for…"
                value={notes}
                onValueChange={setNotes}
                minRows={2}
              />
              {editing ? (
                <div className="pt-2 border-t border-default-200">
                  <NotesSection parentType="PROVIDER" parentId={editing.id} />
                </div>
              ) : (
                <p className="text-xs text-default-400">Save the provider to attach notes.</p>
              )}
            </ModalBody>
            <ModalFooter>
              {editing && (
                <Button variant="light" color="danger" className="mr-auto" onPress={() => archive(onClose)}>
                  Archive
                </Button>
              )}
              <Button variant="light" onPress={onClose}>
                Cancel
              </Button>
              <Button color="primary" isDisabled={!name.trim()} isLoading={saving} onPress={() => save(onClose)}>
                Save
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

// ── Pregnancy modal ──────────────────────────────────────────────────────

function PregnancyModal({
  isOpen,
  onOpenChange,
  pregnancy,
  providers,
  onSaved,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  pregnancy: Pregnancy;
  providers: Provider[];
  onSaved: () => void;
}) {
  const [dueDate, setDueDate] = useState("");
  const [lmpDate, setLmpDate] = useState("");
  const [source, setSource] = useState("OTHER");
  const [providerId, setProviderId] = useState("");
  const [hospital, setHospital] = useState("");
  const [status, setStatus] = useState("ACTIVE");
  const [deliveredAt, setDeliveredAt] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setDueDate(pregnancy.dueDate);
    setLmpDate(pregnancy.lmpDate ?? "");
    setSource(pregnancy.dueDateSource ?? "OTHER");
    setProviderId(pregnancy.providerId ?? "");
    setHospital(pregnancy.hospitalName ?? "");
    setStatus(pregnancy.status ?? "ACTIVE");
    setDeliveredAt(pregnancy.deliveredAt ?? "");
    setNotes(pregnancy.notes ?? "");
  }, [isOpen, pregnancy]);

  // Due date and LMP are 280 days apart; editing one moves the other.
  function onDueChange(v: string) {
    setDueDate(v);
    if (v) setLmpDate(lmpFromDueDate(v));
  }
  function onLmpChange(v: string) {
    setLmpDate(v);
    if (v) {
      setDueDate(dueDateFromLmp(v));
      setSource("LMP");
    }
  }

  const dueChanged = !!dueDate && dueDate !== pregnancy.dueDate;

  async function save(onClose: () => void) {
    if (!dueDate) return;
    setSaving(true);
    try {
      const moved = await updatePregnancy(client, pregnancy, {
        dueDate,
        lmpDate,
        dueDateSource: source,
        providerId,
        hospitalName: hospital,
        status,
        deliveredAt,
        notes,
      });
      addToast({
        title: "Pregnancy updated",
        description: moved > 0 ? `${moved} timeline item${moved === 1 ? "" : "s"} moved to match the new due date.` : undefined,
        color: "success",
      });
      onClose();
      onSaved();
    } catch (err: any) {
      addToast({ title: "Save failed", description: err?.message ?? String(err), color: "danger" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="lg" scrollBehavior="inside">
      <ModalContent>
        {(onClose) => (
          <>
            <ModalHeader>Edit pregnancy</ModalHeader>
            <ModalBody>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <DateInput label="Due date" value={dueDate} onChange={onDueChange} isRequired />
                <DateInput label="First day of last period" value={lmpDate} onChange={onLmpChange} />
              </div>
              <Select
                label="Due date set by"
                selectedKeys={[source]}
                onChange={(e) => e.target.value && setSource(e.target.value)}
              >
                {DUE_DATE_SOURCE_OPTIONS.map((o) => (
                  <SelectItem key={o.key}>{o.label}</SelectItem>
                ))}
              </Select>
              {dueChanged && (
                <p className="text-xs text-warning-600">
                  Open timeline items will move to match the new due date. Done items and ones you added by hand stay put.
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <SearchSelect
                  label="OB / midwife"
                  value={providerId}
                  onChange={(v) => setProviderId(v)}
                  isDisabled={providers.length === 0}
                  options={providers.map((p) => ({ key: p.id, label: p.name }))}
                />
                <Input label="Hospital" value={hospital} onValueChange={setHospital} />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Select
                  label="Status"
                  selectedKeys={[status]}
                  onChange={(e) => e.target.value && setStatus(e.target.value)}
                >
                  {PREGNANCY_STATUS_OPTIONS.map((o) => (
                    <SelectItem key={o.key}>{o.label}</SelectItem>
                  ))}
                </Select>
                {status === "DELIVERED" && (
                  <DateInput label="Birth date" value={deliveredAt} onChange={setDeliveredAt} />
                )}
              </div>
              <NotesField value={notes} onChange={setNotes} minRows={2} />
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={onClose}>
                Cancel
              </Button>
              <Button color="primary" isDisabled={!dueDate} isLoading={saving} onPress={() => save(onClose)}>
                Save
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

// ── Care item modal ──────────────────────────────────────────────────────

function CareItemModal({
  isOpen,
  onOpenChange,
  editing,
  presetStatus,
  pregnancyId,
  personId,
  today,
  onSaved,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  editing: CareItem | null;
  /** Status picked from the row dropdown that needs a date (Scheduled / Done). */
  presetStatus: CareStatus | null;
  pregnancyId: string;
  personId: string;
  today: string;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<string>("VISIT");
  const [status, setStatus] = useState<string>("UPCOMING");
  const [windowStart, setWindowStart] = useState("");
  const [windowEnd, setWindowEnd] = useState("");
  const [scheduledAt, setScheduledAt] = useState(""); // datetime-local value
  const [addToCalendar, setAddToCalendar] = useState(true);
  const [completedAt, setCompletedAt] = useState("");
  const [optional, setOptional] = useState(false);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  // An event already on the calendar this item is (not a visit's own event).
  const [eventId, setEventId] = useState<string | null>(null);
  const [eventLabel, setEventLabel] = useState("");
  const [pickingEvent, setPickingEvent] = useState(false);
  const [events, setEvents] = useState<LinkableEvent[] | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const linked = editing?.eventId && !editing?.visitId ? editing.eventId : null;
    setEventId(linked);
    setEventLabel("");
    setPickingEvent(false);
    setEvents(null);
    if (linked) {
      client.models.homeCalendarEvent
        .get({ id: linked })
        .then((r) => setEventLabel(r.data ? linkableEventLabel(r.data) : "That event is no longer on the calendar"))
        .catch(() => {});
    }
  }, [isOpen, editing]);

  useEffect(() => {
    if (!pickingEvent || events) return;
    loadLinkableEvents(client, careEventRange({ windowStart: windowStart || today, windowEnd: windowEnd || today }))
      .then(setEvents)
      .catch((err) => {
        setEvents([]);
        addToast({ title: "Couldn't load the calendar", description: err?.message ?? String(err), color: "danger" });
      });
  }, [pickingEvent, events, windowStart, windowEnd, today]);

  function pickEvent(id: string) {
    const ev = events?.find((e) => e.id === id);
    if (!ev) return;
    setEventId(ev.id);
    setEventLabel(linkableEventLabel(ev));
    setPickingEvent(false);
    const next = careStatusForEvent(ev, new Date());
    setStatus(next.status);
    if (next.status === "SCHEDULED") setScheduledAt(toLocalInput(next.scheduledAt));
    else setCompletedAt(next.completedAt);
  }

  useEffect(() => {
    if (!isOpen) return;
    setTitle(editing?.title ?? "");
    setCategory(editing?.category ?? "VISIT");
    setStatus(presetStatus ?? editing?.status ?? "UPCOMING");
    setWindowStart(editing?.windowStart ?? today);
    setWindowEnd(editing?.windowEnd ?? today);
    setScheduledAt(toLocalInput(editing?.scheduledAt));
    setAddToCalendar(true);
    setCompletedAt(editing?.completedAt ?? (presetStatus === "DONE" ? today : ""));
    setOptional(!!editing?.optional);
    setNotes(editing?.notes ?? "");
  }, [isOpen, editing, presetStatus, today]);

  const hasVisit = !!editing?.visitId;

  async function save(onClose: () => void) {
    if (!title.trim() || !windowStart || !windowEnd) return;
    const formError = careItemFormError({ title, windowStart, windowEnd, status, scheduledAt });
    if (formError) {
      addToast({ title: formError, color: "warning" });
      return;
    }
    setSaving(true);
    try {
      // Details, then the status with its date (Scheduled books / moves
      // the visit; Done completes a linked planned visit).
      const { visitId } = await saveCareItem(client, {
        itemId: editing?.id,
        pregnancyId,
        personId,
        details: { title, category, windowStart, windowEnd, optional, notes },
        status,
        scheduledAt: status === "SCHEDULED" ? new Date(scheduledAt).toISOString() : null,
        withVisit: addToCalendar && !eventId,
        completedAt,
        eventId: hasVisit ? undefined : eventId,
        today,
      });
      const description = visitId ? "On the calendar as a visit." : undefined;
      addToast({ title: "Saved", description, color: "success" });
      onClose();
      onSaved();
    } catch (err: any) {
      addToast({ title: "Save failed", description: err?.message ?? String(err), color: "danger" });
    } finally {
      setSaving(false);
    }
  }

  async function remove(onClose: () => void) {
    if (!editing) return;
    if (!confirm(careItemDeletePrompt(editing))) return;
    try {
      await deleteCareItem(client, editing.id);
    } catch (err: any) {
      addToast({ title: "Delete failed", description: err?.message ?? String(err), color: "danger" });
      return;
    }
    onClose();
    onSaved();
  }

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="lg" scrollBehavior="inside">
      <ModalContent>
        {(onClose) => (
          <>
            <ModalHeader>{editing ? "Edit timeline item" : "New timeline item"}</ModalHeader>
            <ModalBody>
              <Input label="Title" value={title} onValueChange={setTitle} isRequired />
              <div className="grid grid-cols-2 gap-2">
                <Select
                  label="Category"
                  selectedKeys={[category]}
                  onChange={(e) => e.target.value && setCategory(e.target.value)}
                >
                  {CARE_CATEGORIES.map((c) => (
                    <SelectItem key={c}>{CARE_CATEGORY_LABELS[c]}</SelectItem>
                  ))}
                </Select>
                <Select
                  label="Status"
                  selectedKeys={[status]}
                  onChange={(e) => e.target.value && setStatus(e.target.value)}
                >
                  {CARE_STATUSES.map((st) => (
                    <SelectItem key={st}>{CARE_STATUS_LABELS[st]}</SelectItem>
                  ))}
                </Select>
              </div>

              {status === "SCHEDULED" && (
                <div className="border border-success-200 bg-success-50 rounded-md p-3 space-y-2">
                  <Input
                    type="datetime-local"
                    label="Booked for"
                    placeholder=" "
                    value={scheduledAt}
                    onValueChange={setScheduledAt}
                    isRequired
                    autoFocus
                  />
                  {hasVisit ? (
                    <p className="text-xs text-default-500">
                      Linked to a visit — it and its calendar event move to this time.
                    </p>
                  ) : eventId ? (
                    <p className="text-xs text-default-500">
                      Linked to a calendar event below. Changing this time doesn&apos;t move the event.
                    </p>
                  ) : (
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={addToCalendar}
                        onChange={(e) => setAddToCalendar(e.target.checked)}
                      />
                      Add to the calendar as a visit
                    </label>
                  )}
                </div>
              )}
              {status === "DONE" && (
                <div className="border border-default-200 rounded-md p-3">
                  <DateInput label="Done on" value={completedAt} onChange={setCompletedAt} isRequired />
                  {hasVisit && (
                    <p className="text-xs text-default-500 mt-2">The linked visit is marked completed too.</p>
                  )}
                </div>
              )}

              {!hasVisit && (
                <div className="border border-default-200 rounded-md p-3 space-y-2">
                  <h3 className="text-sm font-semibold">Calendar event</h3>
                  {eventId ? (
                    <div className="flex items-center gap-2 text-sm">
                      <FaCalendarCheck size={12} className="text-default-400 shrink-0" />
                      <a
                        href={`/calendar?event=${eventId}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-primary hover:underline min-w-0 truncate"
                      >
                        {eventLabel || "Linked event"}
                      </a>
                      <Button
                        size="sm"
                        variant="light"
                        className="ml-auto"
                        onPress={() => {
                          setEventId(null);
                          setEventLabel("");
                        }}
                      >
                        Unlink
                      </Button>
                    </div>
                  ) : pickingEvent ? (
                    <SearchSelect
                      label="Event on the calendar"
                      placeholder="Search by title or date"
                      value=""
                      onChange={pickEvent}
                      isLoading={!events}
                      options={(events ?? []).map((e) => ({ key: e.id, label: e.title, detail: linkableEventWhen(e) }))}
                      emptyContent={events ? "No events around this item's window" : "Loading…"}
                    />
                  ) : (
                    <Button size="sm" variant="flat" onPress={() => setPickingEvent(true)}>
                      Link an event already on the calendar
                    </Button>
                  )}
                  <p className="text-xs text-default-400">
                    An upcoming event books this item for its time; a past one marks it done that day.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <DateInput label="Window opens" value={windowStart} onChange={setWindowStart} isRequired />
                <DateInput label="Window closes" value={windowEnd} onChange={setWindowEnd} isRequired />
              </div>
              {editing?.key && (
                <p className="text-xs text-default-400">
                  Standard timeline item — if the due date changes, its window moves too while it&apos;s still open.
                </p>
              )}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={optional} onChange={(e) => setOptional(e.target.checked)} />
                Optional
              </label>
              <NotesField value={notes} onChange={setNotes} minRows={2} />
              {editing && (
                <div className="pt-2 border-t border-default-200">
                  <h3 className="text-sm font-semibold mb-2">Files</h3>
                  <AttachmentSection parentType="CARE_ITEM" parentId={editing.id} />
                </div>
              )}
            </ModalBody>
            <ModalFooter>
              {editing && (
                <Button variant="light" color="danger" className="mr-auto" onPress={() => remove(onClose)}>
                  Delete
                </Button>
              )}
              <Button variant="light" onPress={onClose}>
                Cancel
              </Button>
              <Button
                color="primary"
                isDisabled={!title.trim() || !windowStart || !windowEnd}
                isLoading={saving}
                onPress={() => save(onClose)}
              >
                Save
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
