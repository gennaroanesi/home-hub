import { describe, expect, it } from "vitest";
import { classify, rulesFromDbRows, ruleAppliesToAccount } from "./categories";
import { testRules } from "./rule-tools";

// The same merchant paid from two people's accounts, categorized per account.
const rows = [
  { pattern: "BMW BANK", category: "Car: Payment", sortOrder: 0, active: true },
  { pattern: "BMW BANK", category: "Car: Payment M850i", accountIds: ["gen-checking"], sortOrder: 10, active: true },
  { pattern: "BMW BANK", category: "Car: Payment X4", accountIds: ["cris-checking", "cris-savings"], sortOrder: 20, active: true },
];

describe("rules for particular accounts", () => {
  it("applies only to its accounts; no accounts = every account", () => {
    expect(ruleAppliesToAccount({ pattern: "x", category: "A" }, "any")).toBe(true);
    expect(ruleAppliesToAccount({ pattern: "x", category: "A", accountIds: [] }, null)).toBe(true);
    expect(ruleAppliesToAccount({ pattern: "x", category: "A", accountIds: ["a"] }, "a")).toBe(true);
    expect(ruleAppliesToAccount({ pattern: "x", category: "A", accountIds: ["a"] }, "b")).toBe(false);
    expect(ruleAppliesToAccount({ pattern: "x", category: "A", accountIds: ["a"] }, null)).toBe(false);
  });

  it("is tried before the rules for every account, whatever its position", () => {
    const rules = rulesFromDbRows(rows);
    expect(rules.map((r) => r.category)).toEqual(["Car: Payment M850i", "Car: Payment X4", "Car: Payment"]);
    const tx = (accountId: string, description: string) => classify({ accountId, description, amount: -1000 }, rules).category;
    expect(tx("gen-checking", "BMW BANK BMWFS PYMT")).toBe("Car: Payment M850i");
    expect(tx("cris-checking", "ACH Debit BMW BANK - BMWFS PYMT")).toBe("Car: Payment X4");
    expect(tx("cris-savings", "BMW BANK")).toBe("Car: Payment X4");
    expect(tx("joint", "BMW BANK")).toBe("Car: Payment");
  });

  it("the tester takes an account", () => {
    const rules = rulesFromDbRows(rows);
    expect(testRules("BMW BANK", "out", rules, "cris-checking")?.catRule?.category).toBe("Car: Payment X4");
    expect(testRules("BMW BANK", "out", rules)?.catRule?.category).toBe("Car: Payment");
  });
});
