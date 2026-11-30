import { describe, expect, it } from "vitest";
import { afterLogin, loginHref } from "./login-redirect";

describe("login redirect", () => {
  it("comes back to the page, never off-site", () => {
    expect(loginHref("/finance/transactions?tx=a b")).toBe("/login?next=%2Ffinance%2Ftransactions%3Ftx%3Da%20b");
    expect(loginHref("/")).toBe("/login");
    expect(afterLogin("/finance/transactions?tx=1")).toBe("/finance/transactions?tx=1");
    expect(afterLogin("//evil.com")).toBe("/");
    expect(afterLogin("/\\evil.com")).toBe("/");
    expect(afterLogin("https://evil.com")).toBe("/");
    expect(afterLogin(undefined)).toBe("/");
    expect(afterLogin("/login")).toBe("/");
  });
});
