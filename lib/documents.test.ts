import { describe, expect, it } from "vitest";
import { documentIsSensitive, needsLooseningApproval } from "./documents";

describe("document vault helpers", () => {
  it("treats unset as sensitive", () => {
    expect(documentIsSensitive({})).toBe(true);
    expect(documentIsSensitive({ isSensitive: null })).toBe(true);
    expect(documentIsSensitive({ isSensitive: true })).toBe(true);
    expect(documentIsSensitive({ isSensitive: false })).toBe(false);
  });
});

describe("needsLooseningApproval", () => {
  it("asks Duo only to switch an existing sensitive document to not sensitive", () => {
    expect(needsLooseningApproval(null, false)).toBe(false);
    expect(needsLooseningApproval(undefined, true)).toBe(false);
    expect(needsLooseningApproval({ isSensitive: null }, false)).toBe(true);
    expect(needsLooseningApproval({ isSensitive: true }, false)).toBe(true);
    expect(needsLooseningApproval({ isSensitive: false }, false)).toBe(false);
    expect(needsLooseningApproval({ isSensitive: true }, true)).toBe(false);
  });
});
