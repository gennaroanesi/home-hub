import { describe, expect, it, vi } from "vitest";
import { DUO_TIMEOUT_MESSAGE, fetchDocumentContent, fetchDocumentsContent, type ContentFetch } from "./document-content";

type Step = { status: number; body?: unknown; badJson?: boolean };

function scripted(steps: Step[]) {
  const calls: { path: string; init?: Parameters<ContentFetch>[1] }[] = [];
  const fetch: ContentFetch = async (path, init) => {
    calls.push({ path, init });
    const step = steps.shift();
    if (!step) throw new Error(`unexpected call ${path}`);
    return {
      ok: step.status >= 200 && step.status < 300,
      status: step.status,
      json: async () => {
        if (step.badJson) throw new SyntaxError("not json");
        return step.body;
      },
    };
  };
  return { fetch, calls };
}

// Fake clock: each sleep advances it.
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

describe("fetchDocumentContent", () => {
  it("returns straight away for a non-sensitive document", async () => {
    const { fetch, calls } = scripted([{ status: 200, body: { url: "https://s3/x" } }]);
    const r = await fetchDocumentContent("d1", { fetch, download: true });
    expect(r).toEqual({ ok: true, content: { url: "https://s3/x" } });
    expect(calls.map((c) => c.path)).toEqual(["/api/documents/d1/content?download=1"]);
  });

  it("asks for approval, polls with the header while waiting, then releases", async () => {
    const { fetch, calls } = scripted([
      { status: 403, body: { error: "duo_required" } },
      { status: 202, body: { approval: "tok", duoUsername: "gennaro" } },
      { status: 202, body: { status: "waiting" } },
      { status: 200, body: { documentNumber: "123" } },
    ]);
    const onDuoPush = vi.fn();
    const r = await fetchDocumentContent("d1", { fetch, onDuoPush, ...clock() });
    expect(r).toEqual({ ok: true, content: { documentNumber: "123" } });
    expect(onDuoPush).toHaveBeenCalledWith("gennaro");
    expect(calls[1]).toEqual({ path: "/api/documents/d1/approval", init: { method: "POST" } });
    expect(calls[2].init?.headers).toEqual({ "X-Document-Approval": "tok" });
    expect(calls[3].path).toBe("/api/documents/d1/content");
  });

  it("reports a denied push", async () => {
    const { fetch } = scripted([
      { status: 403, body: { error: "duo_required" } },
      { status: 202, body: { approval: "tok" } },
      { status: 403, body: { error: "Duo push deny: Login request denied." } },
    ]);
    const r = await fetchDocumentContent("d1", { fetch, ...clock() });
    expect(r).toEqual({ ok: false, reason: "denied", error: "Duo push deny: Login request denied." });
  });

  it("times out after the deadline", async () => {
    const steps: Step[] = [
      { status: 403, body: { error: "duo_required" } },
      { status: 202, body: { approval: "tok" } },
    ];
    for (let i = 0; i < 10; i++) steps.push({ status: 202, body: { status: "waiting" } });
    const { fetch, calls } = scripted(steps);
    const r = await fetchDocumentContent("d1", { fetch, timeoutMs: 10_000, intervalMs: 2000, ...clock() });
    expect(r).toEqual({ ok: false, reason: "timeout", error: DUO_TIMEOUT_MESSAGE });
    expect(calls).toHaveLength(2 + 5);
  });

  it("refetches without a push when the approval says it isn't sensitive any more", async () => {
    const { fetch } = scripted([
      { status: 403, body: { error: "duo_required" } },
      { status: 200, body: { approval: null } },
      { status: 200, body: { url: "u" } },
    ]);
    const onDuoPush = vi.fn();
    const r = await fetchDocumentContent("d1", { fetch, onDuoPush });
    expect(r).toEqual({ ok: true, content: { url: "u" } });
    expect(onDuoPush).not.toHaveBeenCalled();
  });

  it("surfaces other errors, including non-JSON gateway responses", async () => {
    const notFound = scripted([{ status: 404, body: { error: "No such document" } }]);
    expect(await fetchDocumentContent("d1", { fetch: notFound.fetch })).toEqual({ ok: false, reason: "error", error: "No such document" });

    const gateway = scripted([{ status: 504, badJson: true }]);
    const r = await fetchDocumentContent("d1", { fetch: gateway.fetch });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Timed out waiting for Duo approval/);

    const noDuo = scripted([
      { status: 403, body: { error: "duo_required" } },
      { status: 403, body: { error: "Link your Duo account in /security first." } },
    ]);
    expect(await fetchDocumentContent("d1", { fetch: noDuo.fetch })).toEqual({
      ok: false,
      reason: "error",
      error: "Link your Duo account in /security first.",
    });
  });
});

describe("fetchDocumentsContent", () => {
  it("sends one push for the sensitive ones, polls the first, then fetches the rest with the same approval", async () => {
    const { fetch, calls } = scripted([
      { status: 202, body: { approval: "tok", duoUsername: "g", documentIds: ["p1", "p2"] } },
      { status: 202, body: { status: "waiting" } },
      { status: 200, body: { url: "https://s3/p1" } },
      { status: 200, body: { url: "https://s3/open" } },
      { status: 200, body: { url: "https://s3/p2", documentNumber: "X1" } },
    ]);
    const onDuoPush = vi.fn();
    const r = await fetchDocumentsContent(["p1", "open", "p2"], { fetch, download: true, onDuoPush, ...clock() });
    expect(r).toEqual({
      ok: true,
      contents: { p1: { url: "https://s3/p1" }, open: { url: "https://s3/open" }, p2: { url: "https://s3/p2", documentNumber: "X1" } },
      failed: {},
    });
    expect(onDuoPush).toHaveBeenCalledTimes(1);
    expect(calls[0].path).toBe("/api/documents/approval");
    expect(JSON.parse(calls[0].init!.body!)).toEqual({ documentIds: ["p1", "open", "p2"] });
    expect(calls.slice(1).map((c) => [c.path, c.init?.headers ?? null])).toEqual([
      ["/api/documents/p1/content?download=1", { "X-Document-Approval": "tok" }],
      ["/api/documents/p1/content?download=1", { "X-Document-Approval": "tok" }],
      ["/api/documents/open/content?download=1", null],
      ["/api/documents/p2/content?download=1", { "X-Document-Approval": "tok" }],
    ]);
  });

  it("needs no push when none is sensitive, and reports the ones that fail", async () => {
    const { fetch } = scripted([
      { status: 200, body: { approval: null } },
      { status: 200, body: { url: "https://s3/a" } },
      { status: 404, body: { error: "This document has no file or number" } },
    ]);
    const onDuoPush = vi.fn();
    const r = await fetchDocumentsContent(["a", "b"], { fetch, onDuoPush });
    expect(r).toEqual({ ok: true, contents: { a: { url: "https://s3/a" } }, failed: { b: "This document has no file or number" } });
    expect(onDuoPush).not.toHaveBeenCalled();
  });

  it("stops on a denied push or no answer", async () => {
    const denied = scripted([
      { status: 202, body: { approval: "tok", documentIds: ["p1"] } },
      { status: 403, body: { error: "Duo push deny: Login request denied." } },
    ]);
    expect(await fetchDocumentsContent(["p1"], { fetch: denied.fetch, ...clock() })).toEqual({ ok: false, reason: "denied", error: "Duo push deny: Login request denied." });
    const waiting = scripted([{ status: 202, body: { approval: "tok", documentIds: ["p1"] } }, ...Array.from({ length: 50 }, () => ({ status: 202, body: { status: "waiting" } }))]);
    expect(await fetchDocumentsContent(["p1"], { fetch: waiting.fetch, timeoutMs: 10_000, ...clock() })).toEqual({ ok: false, reason: "timeout", error: DUO_TIMEOUT_MESSAGE });
  });
});
