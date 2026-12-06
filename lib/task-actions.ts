// The task rules, run by the task ops (lib/ops/tasks.ts: save_task,
// set_task_done) for every surface:
//   - recurring task done → taskOccurrenceAction(COMPLETE), which logs the
//     occurrence and rolls the task to its next cycle server-side
//   - one-off task done   → mark completed + pause its reminders
//   - reopen              → clear completion + resume its reminders
//   - a recurring task's date edited → taskOccurrenceAction(RESCHEDULE),
//     so its open occurrence moves too (rescheduleIfMoved)
//
// Screens don't call these: they call the ops. The client is `any` for the
// same reason as lib/reminder-parent.ts.

import { pauseRemindersFor, resumeRemindersFor } from "./reminder-parent";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DataClient = any;

interface TaskRow {
  id: string;
  isCompleted?: boolean | null;
  recurrence?: string | null;
}

export interface TaskActionResult {
  title: string;
  description?: string;
}

async function occurrenceAction(client: DataClient, args: Record<string, unknown>): Promise<void> {
  const { data: result, errors } = await client.mutations.taskOccurrenceAction(args);
  if (errors?.length) throw new Error(errors[0].message);
  if (result && !result.ok) throw new Error(result.message ?? "rejected");
}

/** Marks a task done (done: true) or reopens it. `byPersonId` is who did it, for a recurring task's log. */
export async function setTaskDone(
  client: DataClient,
  task: TaskRow,
  done: boolean,
  byPersonId: string | null,
): Promise<TaskActionResult> {
  if (!done) {
    if (!task.isCompleted) return { title: "Task is open" };
    await client.models.homeTask.update({ id: task.id, isCompleted: false, completedAt: null });
    await resumeRemindersFor(client, task.id);
    return { title: "Task reopened" };
  }
  if (task.recurrence) {
    await occurrenceAction(client, { action: "COMPLETE", taskId: task.id, byPersonId });
    return { title: "Marked done", description: "Next cycle scheduled" };
  }
  if (task.isCompleted) return { title: "Task already done" };
  await client.models.homeTask.update({ id: task.id, isCompleted: true, completedAt: new Date().toISOString() });
  await pauseRemindersFor(client, task.id);
  return { title: "Task completed" };
}

/**
 * After saving a task: when it's recurring and its due date changed, move
 * the open occurrence with it. Without this the task (home page) and the
 * occurrence (Tasks page, week planner) disagree on when it's due.
 */
export async function rescheduleIfMoved(
  client: DataClient,
  task: { id: string; recurrence?: string | null; dueDate?: string | null },
  previousDueDate: string | null | undefined,
): Promise<void> {
  if (!task.recurrence || !task.dueDate) return;
  if (previousDueDate && new Date(previousDueDate).getTime() === new Date(task.dueDate).getTime()) return;
  await occurrenceAction(client, { action: "RESCHEDULE", taskId: task.id, scheduledFor: task.dueDate });
}
