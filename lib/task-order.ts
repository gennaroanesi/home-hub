// The order task lists show (web /tasks, phone More → Tasks): by the day
// they're due, sooner first, then by title; tasks with no date last.
// Recurring and one-off tasks mix. Same-day times don't reorder rows, so a
// list keeps its order when it reloads after a task is completed or edited.

type Orderable = { id: string; title?: string | null; dueDate?: string | null };

/** The local calendar day of a due date ("2026-12-08"), or null. */
export function taskDueDay(dueDate: string | null | undefined): string | null {
  if (!dueDate) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return dueDate;
  const d = new Date(dueDate);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function compareTasks(a: Orderable, b: Orderable): number {
  const da = taskDueDay(a.dueDate);
  const db = taskDueDay(b.dueDate);
  if (da !== db) {
    if (!da) return 1;
    if (!db) return -1;
    return da < db ? -1 : 1;
  }
  return (a.title ?? "").localeCompare(b.title ?? "", undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id);
}

export const sortTasks = <T extends Orderable>(tasks: T[]): T[] => [...tasks].sort(compareTasks);
