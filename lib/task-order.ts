// The order task lists show (web /tasks, phone More → Tasks, the home
// page on both, the week planner): by the day
// they're due, sooner first, then by title; tasks with no date last.
// Recurring and one-off tasks mix. Same-day times don't reorder rows, so a
// list keeps its order when it reloads after a task is completed or edited.

type Orderable = { id: string; title?: string | null; dueDate?: string | null };

/** The local calendar day of a due date ("2026-12-08"), or null. */
export function taskDueDay(dueDate: string | Date | null | undefined): string | null {
  if (!dueDate) return null;
  if (typeof dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return dueDate;
  const d = new Date(dueDate);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Sooner day first, no day last, then title (case aside). For lists that work out a task's date themselves (home: a repeating task's next time). */
export function compareDayTitle(
  a: { when: string | Date | null | undefined; title?: string | null },
  b: { when: string | Date | null | undefined; title?: string | null },
): number {
  const da = taskDueDay(a.when);
  const db = taskDueDay(b.when);
  if (da !== db) {
    if (!da) return 1;
    if (!db) return -1;
    return da < db ? -1 : 1;
  }
  return (a.title ?? "").localeCompare(b.title ?? "", undefined, { sensitivity: "base" });
}

export function compareTasks(a: Orderable, b: Orderable): number {
  return compareDayTitle({ when: a.dueDate, title: a.title }, { when: b.dueDate, title: b.title }) || a.id.localeCompare(b.id);
}

export const sortTasks = <T extends Orderable>(tasks: T[]): T[] => [...tasks].sort(compareTasks);
