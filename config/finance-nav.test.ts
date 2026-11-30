import { describe, expect, it } from "vitest";
import { FINANCE_GROUPS, financeGroupFor } from "./finance-nav";

describe("finance groups", () => {
  it("puts every page in exactly one group", () => {
    const hrefs = FINANCE_GROUPS.flatMap((g) => g.pages.map((p) => p.href));
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
  it("finds the group of a page, a detail page and the overview", () => {
    expect(financeGroupFor("/finance")?.key).toBe("overview");
    expect(financeGroupFor("/finance/budget")?.key).toBe("planning");
    expect(financeGroupFor("/finance/transactions")?.key).toBe("spending");
    expect(financeGroupFor("/finance/accounts/abc")?.key).toBe("setup");
    expect(financeGroupFor("/finance/rules")?.key).toBe("setup");
    expect(financeGroupFor("/finance/loans/abc")?.key).toBe("worth");
    expect(financeGroupFor("/finance/cash-flow")?.key).toBe("planning");
    expect(financeGroupFor("/calendar")).toBeNull();
  });
});
