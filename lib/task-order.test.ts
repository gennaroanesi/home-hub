import { describe, expect, it } from "vitest";
import { sortTasks, taskDueDay } from "./task-order";

describe("task order", () => {
  it("sorts by due day, then title; no date last", () => {
    const at = (h: number, day = 9) => new Date(2026, 11, day, h).toISOString();
    const tasks = [
      { id: "1", title: "zebra", dueDate: at(8) },
      { id: "2", title: "No date b", dueDate: null },
      { id: "3", title: "apple", dueDate: at(20) },
      { id: "4", title: "Banana", dueDate: at(9, 8) },
      { id: "5", title: "no date a" },
    ];
    expect(sortTasks(tasks).map((t) => t.title)).toEqual(["Banana", "apple", "zebra", "no date a", "No date b"]);
  });
  it("reads a due day in local time", () => {
    expect(taskDueDay(new Date(2026, 11, 8, 23, 30).toISOString())).toBe("2026-12-08");
    expect(taskDueDay("2026-12-08")).toBe("2026-12-08");
    expect(taskDueDay(null)).toBeNull();
  });
});
