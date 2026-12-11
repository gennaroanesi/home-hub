// Live updates: a screen subscribes to the models it shows (AppSync
// onCreate / onUpdate / onDelete through the Amplify data client) and
// reloads with its own loader when any of them changes, so one person's
// edit shows on every other open device. Every write goes through AppSync
// (screens, ops and the Lambdas alike), so every change fires one.
//
// We reload rather than patch rows in place (observeQuery): most screens
// show computed reads (get_week_plan, list_checklists' sections) that a
// single row can't update, and a reload keeps one code path for both.
// Changes arriving together are folded into one reload (`debounceMs`).
// web: components/use-live-refresh.ts; phone: mobile/lib/useLiveRefresh.ts

export const LIVE_MODELS = {
  checklists: ["homeChecklist", "homeChecklistItem"],
  tasks: ["homeTask", "homeTaskOccurrence"],
  calendar: ["homeCalendarEvent", "homeCalendarDay"],
} as const;

export type LiveModel = (typeof LIVE_MODELS)[keyof typeof LIVE_MODELS][number];

interface Subscribable {
  subscribe(observer: { next: (value: unknown) => void; error?: (err: unknown) => void }): { unsubscribe(): void };
}
type ModelSubs = Partial<Record<"onCreate" | "onUpdate" | "onDelete", () => Subscribable>>;

export interface LiveClient {
  models: Record<string, unknown>;
}

const OPS = ["onCreate", "onUpdate", "onDelete"] as const;

/** Subscribes to every change of `models`; returns the function that stops it. */
export function subscribeModels(client: LiveClient, models: readonly string[], onChange: (model: string) => void): () => void {
  const subs: { unsubscribe(): void }[] = [];
  for (const model of new Set(models)) {
    const m = client.models[model] as ModelSubs | undefined;
    if (!m) continue;
    for (const op of OPS) {
      const make = m[op];
      if (typeof make !== "function") continue;
      try {
        subs.push(
          make.call(m).subscribe({
            next: () => onChange(model),
            // A dropped socket: the platform hook reloads when the screen
            // comes back into view, which covers what was missed.
            error: (err) => console.warn(`live ${model}.${op}:`, err),
          }),
        );
      } catch (err) {
        console.warn(`live ${model}.${op}:`, err);
      }
    }
  }
  return () => {
    for (const s of subs) {
      try {
        s.unsubscribe();
      } catch {
        /* already closed */
      }
    }
  };
}

/** Folds calls arriving within `ms` into one call of `fn` (trailing). */
export function debounced(fn: () => void, ms: number): { call(): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    call() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        fn();
      }, ms);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
