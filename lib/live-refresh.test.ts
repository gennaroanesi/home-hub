import { describe, expect, it, vi } from "vitest";
import { debounced, subscribeModels } from "./live-refresh";

function fakeClient(models: string[]) {
  const observers: Record<string, ((v: unknown) => void)[]> = {};
  const closed: string[] = [];
  const client = {
    models: Object.fromEntries(
      models.map((m) => [
        m,
        Object.fromEntries(
          (["onCreate", "onUpdate", "onDelete"] as const).map((op) => [
            op,
            () => ({
              subscribe: ({ next }: { next: (v: unknown) => void }) => {
                (observers[`${m}.${op}`] ??= []).push(next);
                return { unsubscribe: () => closed.push(`${m}.${op}`) };
              },
            }),
          ]),
        ),
      ]),
    ),
  };
  return { client, observers, closed };
}

describe("subscribeModels", () => {
  it("hears creates, updates and deletes of each model once, and stops them all", () => {
    const { client, observers, closed } = fakeClient(["homeTask", "homeTaskOccurrence"]);
    const seen: string[] = [];
    const stop = subscribeModels(client, ["homeTask", "homeTaskOccurrence", "homeTask", "missingModel"], (m) => seen.push(m));
    expect(Object.keys(observers)).toHaveLength(6);
    observers["homeTask.onUpdate"][0]({});
    observers["homeTaskOccurrence.onCreate"][0]({});
    expect(seen).toEqual(["homeTask", "homeTaskOccurrence"]);
    stop();
    expect(closed).toHaveLength(6);
  });
});

describe("debounced", () => {
  it("folds a burst of changes into one reload", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounced(fn, 700);
    d.call();
    d.call();
    vi.advanceTimersByTime(500);
    d.call();
    vi.advanceTimersByTime(699);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    d.call();
    d.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
