// Tasks: create, update and done / reopen (complete_task), for every surface (web and
// phone through callOp, Janet, the API). The rules live in lib/task-actions.ts;
// these ops add who may be assigned (choresAssignable: a household member
// without Chores, a baby, can't be handed a task) and name resolution.

import { z } from "zod/v4";
import { listAllPages } from "../list-all";
import { isHouseholdMember } from "../household";
import { choresAssignable, hasFeature } from "../person-features";
import { rescheduleIfMoved, setTaskDone } from "../task-actions";
import { getHouseholdTimezone } from "../household-settings";
import { todayIso } from "../finance/dates";
import type { OpContext } from "./context";
import { OpError, defineOp } from "./define";

/* eslint-disable @typescript-eslint/no-explicit-any */

type PersonRow = { id: string; name: string; cognitoUsername?: string | null; groups?: (string | null)[] | null; features?: any; active?: boolean | null };

export async function loadPeople(ctx: OpContext): Promise<PersonRow[]> {
  return listAllPages<PersonRow>(ctx.client.models.homePerson);
}

/** The person behind the call: the login on web / phone, else the sender's name (Janet, the API). */
export function actorPerson(ctx: OpContext, people: PersonRow[]): PersonRow | null {
  if (ctx.actor.username) {
    const byLogin = people.find((p) => p.cognitoUsername === ctx.actor.username);
    if (byLogin) return byLogin;
  }
  const name = (ctx.actor.personName ?? "").trim().toLowerCase();
  return name ? people.find((p) => p.name.toLowerCase() === name) ?? null : null;
}

/**
 * Names → person ids. "both" = the household members who count in "both"
 * (BOTH feature), "household" / "all" / "everyone" = every household member.
 * An unknown name is an error, never dropped.
 */
export function resolvePeopleNames(names: string[], people: PersonRow[]): string[] {
  const household = people.filter((p) => isHouseholdMember(p) && p.active !== false);
  const ids: string[] = [];
  for (const raw of names) {
    const n = raw.trim().toLowerCase();
    if (!n) continue;
    if (n === "both") {
      const adults = household.filter((p) => hasFeature(p, "BOTH"));
      ids.push(...(adults.length ? adults : household).map((p) => p.id));
    } else if (["household", "all", "everyone"].includes(n)) {
      ids.push(...household.map((p) => p.id));
    } else {
      const match = people.find((p) => p.name.toLowerCase() === n) ?? people.find((p) => p.name.toLowerCase().split(/\s+/)[0] === n);
      if (!match) throw new OpError(`No one called "${raw}"`);
      ids.push(match.id);
    }
  }
  return [...new Set(ids)];
}

const TaskOut = z.object({
  id: z.string(),
  title: z.string(),
  dueDate: z.string().nullable(),
  recurrence: z.string().nullable(),
  isCompleted: z.boolean(),
  assignedPersonIds: z.array(z.string()),
});

const taskOut = (t: any) => ({
  id: t.id,
  title: t.title,
  dueDate: t.dueDate ?? null,
  recurrence: t.recurrence ?? null,
  isCompleted: !!t.isCompleted,
  assignedPersonIds: (t.assignedPersonIds ?? []).filter(Boolean),
});

const CREATED_BY: Record<string, string> = { web: "ui", mobile: "mobile", whatsapp: "agent", api: "api", cli: "cli" };

const SaveFields = {
  title: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  assignedPeople: z.array(z.string()).optional().describe("Names; 'both' = the adults, 'household' = everyone at home; [] = household task"),
  assignedPersonIds: z.array(z.string()).optional(),
  dueDate: z.string().nullable().optional().describe("ISO 8601 datetime; null or '' clears"),
  recurrence: z.string().nullable().optional().describe("RRULE, e.g. RRULE:FREQ=WEEKLY;BYDAY=MO; null or '' clears"),
};
type SaveInput = { taskId?: string } & { [K in keyof typeof SaveFields]?: z.infer<(typeof SaveFields)[K]> };
const SaveOut = z.object({ task: TaskOut, warning: z.string().optional() });

/** Create (no taskId) or edit a task: who may be assigned, a moved repeating task's next occurrence. */
async function saveTaskRow(ctx: OpContext, input: SaveInput): Promise<z.infer<typeof SaveOut>> {
  const M = ctx.client.models;
  const before = input.taskId ? (await M.homeTask.get({ id: input.taskId })).data : null;
  if (input.taskId && !before) throw new OpError(`No task ${input.taskId}`);
  if (!before && !input.title?.trim()) throw new OpError("A new task needs a title");

  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) patch.title = input.title.trim();
  if (input.description !== undefined) patch.description = input.description?.trim() || null;
  if (input.dueDate !== undefined) {
    if (input.dueDate && Number.isNaN(new Date(input.dueDate).getTime())) throw new OpError(`"${input.dueDate}" isn't a date`);
    patch.dueDate = input.dueDate ? new Date(input.dueDate).toISOString() : null;
  }
  if (input.recurrence !== undefined) patch.recurrence = input.recurrence?.trim() || null;
  if (input.assignedPeople !== undefined || input.assignedPersonIds !== undefined) {
    const people = await loadPeople(ctx);
    const ids = [...(input.assignedPersonIds ?? []), ...resolvePeopleNames(input.assignedPeople ?? [], people)];
    const assignable = new Set(choresAssignable(people).map((p) => p.id));
    const named = new Set(input.assignedPersonIds ?? []);
    for (const id of ids) {
      const p = people.find((x) => x.id === id);
      if (!p) throw new OpError(`No person ${id}`);
      // A group word ("both", "household") just leaves out who can't take chores; a person picked by name can't be.
      if (!assignable.has(id) && (named.has(id) || (input.assignedPeople ?? []).some((n) => n.trim().toLowerCase() === p.name.toLowerCase())))
        throw new OpError(`${p.name} doesn't take chores (turn on Chores on their profile)`);
    }
    patch.assignedPersonIds = [...new Set(ids.filter((id) => assignable.has(id)))];
  }

  let saved: any;
  if (before) {
    const r = await M.homeTask.update({ id: before.id, ...patch });
    if (r.errors?.length) throw new Error(r.errors[0].message);
    saved = r.data;
  } else {
    const r = await M.homeTask.create({
      assignedPersonIds: [],
      ...patch,
      isCompleted: false,
      createdBy: CREATED_BY[ctx.actor.via] ?? ctx.actor.via,
    });
    if (r.errors?.length) throw new Error(r.errors[0].message);
    saved = r.data;
  }
  try {
    if (before) await rescheduleIfMoved(ctx.client, saved, before.dueDate);
  } catch (err) {
    return { task: taskOut(saved), warning: `Saved, but its next occurrence wasn't moved: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { task: taskOut(saved) };
}

export const createTask = defineOp({
  name: "create_task",
  domain: "tasks",
  access: "write",
  description:
    "Create a household task. Use recurrence (an RRULE) for repeating tasks. Assign with assignedPeople (names; 'both' = the adults, " +
    "'household' = everyone at home; empty = a household task). People without Chores on their profile (a baby) can't be assigned.",
  input: z.object({ ...SaveFields, title: z.string().min(1) }),
  output: SaveOut,
  run: (ctx, input) => saveTaskRow(ctx, input),
});

export const updateTask = defineOp({
  name: "update_task",
  domain: "tasks",
  access: "write",
  description:
    "Change a task by its ID; only the fields given change. Moving a repeating task's dueDate moves its next occurrence too. To finish or reopen one, use complete_task.",
  input: z.object({ taskId: z.string(), ...SaveFields }),
  output: SaveOut,
  run: (ctx, input) => saveTaskRow(ctx, input),
});

export const setTaskDoneOp = defineOp({
  name: "complete_task",
  domain: "tasks",
  access: "write",
  description:
    "Mark a task done by its ID, or reopen it with done: false. A repeating task logs this time and moves on to its next date; " +
    "a one-off task's reminders pause while it's done and resume when it's reopened.",
  input: z.object({ taskId: z.string(), done: z.boolean().default(true) }),
  output: z.object({ task: TaskOut, title: z.string(), description: z.string().optional() }),
  async run(ctx, input) {
    const M = ctx.client.models;
    const { data: task } = await M.homeTask.get({ id: input.taskId });
    if (!task) throw new OpError(`No task ${input.taskId}`);
    const me = input.done && task.recurrence ? actorPerson(ctx, await loadPeople(ctx)) : null;
    const result = await setTaskDone(ctx.client, task, input.done, me?.id ?? null);
    const { data: after } = await M.homeTask.get({ id: input.taskId });
    return { task: taskOut(after ?? task), ...result };
  },
});

/** A person's name or a word for several ("both", "household"): their ids, or an error for an unknown name. */
function personFilter(name: string | undefined, people: PersonRow[]): Set<string> | null {
  return name?.trim() ? new Set(resolvePeopleNames([name], people)) : null;
}

export const listTasks = defineOp({
  name: "list_tasks",
  domain: "tasks",
  access: "read",
  description:
    "List open (incomplete) tasks, soonest due first (no due date last), each with who it's for (empty = the household's) and whether it's overdue in the household's time zone. " +
    "With person, only theirs plus the household's (unassigned) ones.",
  input: z.object({
    person: z.string().optional().describe("Person name to filter by ('both' = the adults)"),
    dueBy: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Only tasks due on or before this day (YYYY-MM-DD); ones with no due date are left out"),
  }),
  output: z.object({
    today: z.string(),
    tasks: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        description: z.string().nullable(),
        dueDate: z.string().nullable(),
        overdue: z.boolean(),
        recurrence: z.string().nullable(),
        assignedPeople: z.array(z.string()),
        assignedPersonIds: z.array(z.string()),
      }),
    ),
    count: z.number(),
  }),
  async run(ctx, input) {
    const [rows, people, tz] = await Promise.all([
      listAllPages<any>(ctx.client.models.homeTask, { filter: { isCompleted: { eq: false } } }),
      loadPeople(ctx),
      getHouseholdTimezone(ctx.client),
    ]);
    const today = todayIso(tz);
    const only = personFilter(input.person, people);
    const names = new Map(people.map((p) => [p.id, p.name]));
    const tasks = rows
      .filter((t) => !t.isCompleted)
      .map((t) => ({ ...taskOut(t), description: t.description ?? null }))
      .filter((t) => !only || !t.assignedPersonIds.length || t.assignedPersonIds.some((id: string) => only.has(id)))
      .filter((t) => !input.dueBy || (!!t.dueDate && t.dueDate.slice(0, 10) <= input.dueBy))
      .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.title.localeCompare(b.title))
      .map((t) => ({
        id: t.id,
        title: t.title,
        description: t.description,
        dueDate: t.dueDate,
        overdue: !!t.dueDate && t.dueDate.slice(0, 10) < today,
        recurrence: t.recurrence,
        assignedPeople: t.assignedPersonIds.map((id: string) => names.get(id) ?? "?"),
        assignedPersonIds: t.assignedPersonIds,
      }));
    return { today, tasks, count: tasks.length };
  },
});

export const taskOps = [listTasks, createTask, updateTask, setTaskDoneOp] as const;
