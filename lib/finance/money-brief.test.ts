import { describe, expect, it } from "vitest";
import { moneyBrief, moneyBriefLines, moneySection, needsAttention } from "./money-brief";

const today = "2026-12-05";
const row = (date: string, description: string, scheduled: number, extra: Record<string, unknown> = {}) => ({
  date,
  description,
  scheduled,
  amount: -scheduled,
  account: "Joint Checking",
  toAccount: null,
  balance: 5000,
  overdue: false,
  low: false,
  totalLow: false,
  lowAccount: null,
  ...extra,
});

describe("morning money brief", () => {
  const summary = {
    forecast: {
      buffer: 2000,
      rows: [
        row("2026-12-03", "Water bill", 80, { overdue: true }),
        row("2026-12-05", "Mortgage", 3200),
        row("2026-12-06", "Internet", 90),
        row("2026-12-12", "Car insurance", 400, { low: true, lowAccount: { name: "Joint Checking", balance: 650, min: 1000 } }),
        row("2026-12-30", "Daycare", 2000, { low: true, totalLow: true, balance: 100 }),
      ],
    },
    budget: {
      elapsed: 5 / 31,
      lines: [
        { name: "Dining", budgeted: 600, spent: 560, period: "MONTHLY" },
        { name: "Groceries", budgeted: 1100, spent: 1250, period: "MONTHLY" },
        { name: "Shopping", budgeted: 1000, spent: 300, period: "MONTHLY" },
        { name: "Travel", budgeted: 3000, spent: 2900, period: "ANNUALLY" },
      ],
    },
  };

  it("picks payments due by tomorrow, the first dip within two weeks, and hot monthly lines", () => {
    const b = moneyBrief(summary, today);
    expect(b.due.map((d) => d.description)).toEqual(["Water bill", "Mortgage", "Internet"]);
    expect(b.low).toMatchObject({ date: "2026-12-12", account: "Joint Checking", balance: 650, min: 1000, after: "Car insurance" });
    expect(b.hot.map((h) => [h.name, h.over])).toEqual([["Groceries", true], ["Dining", false]]);
    expect(needsAttention(b)).toBe(true);
  });

  it("follows the reminder's money options", () => {
    const b = moneyBrief(summary, today, { due: false, lowWithinDays: 30, hotShare: 0.95 });
    expect(b.due.map((d) => d.description)).toEqual(["Water bill"]);
    expect(b.low?.date).toBe("2026-12-12");
    expect(b.hot.map((h) => h.name)).toEqual(["Groceries"]);
    const quiet = moneyBrief(summary, today, { late: false, due: false, lowBalance: false, hotLines: false });
    expect(quiet).toEqual({ due: [], low: null, hot: [] });
    expect(needsAttention(quiet)).toBe(false);
    expect(moneyBrief(summary, today, { lowWithinDays: 3 }).low).toBeNull();
  });

  it("writes the lines most urgent first", () => {
    const lines = moneyBriefLines(moneyBrief(summary, today), today);
    expect(lines[0]).toBe("⚠️ Joint Checking may drop to $650 Dec 12 after Car insurance (under its $1,000 buffer)");
    expect(lines[1]).toBe("⚠️ No payment seen yet: Water bill $80");
    expect(lines[2]).toBe("• Due today: Mortgage $3,200 from Joint Checking");
    expect(lines[3]).toBe("• Due tomorrow: Internet $90 from Joint Checking");
    expect(lines[4]).toBe("🔴 Groceries: $1,250 of $1,100, over");
    expect(lines[5]).toBe("🟠 Dining: $560 of $600 already");
  });

  it("late money in is noted but isn't an alert; long late lists are capped", () => {
    const rows = [
      row("2026-12-05", "Salary", -5500, { overdue: true, amount: 5500 }),
      ...["A", "B", "C", "D"].map((n) => row("2026-12-05", `Card ${n}`, 100, { overdue: true })),
    ];
    const b = moneyBrief({ forecast: { buffer: 0, rows: rows.slice(0, 1) } }, today);
    expect(needsAttention(b)).toBe(false);
    expect(moneyBriefLines(b, today)).toEqual(["• Not in yet: Salary $5,500"]);
    const many = moneyBriefLines(moneyBrief({ forecast: { buffer: 0, rows } }, today), today);
    expect(many).toEqual(["⚠️ No payment seen yet: Card A $100", "⚠️ No payment seen yet: Card B $100", "⚠️ No payment seen yet: Card C $100", "…and 2 more past their date (Scheduled page)"]);
  });

  it("a line near its amount late in the month isn't hot; nothing to say = no section", () => {
    const late = moneyBrief({ budget: { elapsed: 0.8, lines: [{ name: "Dining", budgeted: 600, spent: 560, period: "MONTHLY" }] } }, today);
    expect(late.hot).toEqual([]);
    expect(needsAttention(late)).toBe(false);
    expect(moneySection(late, today)).toBeNull();
  });
});
