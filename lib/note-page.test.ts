import { describe, expect, it } from "vitest";
import { MAX_PAGE_STATE_BYTES, heightFromMessage, pageDocument, pageProblem, pageText, pageTitle, parsePageState, stateFromMessage } from "./note-page";

describe("page notes", () => {
  it("puts the CSP and the bridge ahead of the page's own scripts", () => {
    const doc = pageDocument("<html><head><title>T</title><script>window.x=1</script></head><body>hi</body></html>", { a: 1 }, "web");
    const bridge = doc.indexOf("window.hh=");
    expect(doc.indexOf("Content-Security-Policy")).toBeGreaterThan(-1);
    expect(bridge).toBeGreaterThan(-1);
    expect(bridge).toBeLessThan(doc.indexOf("window.x=1"));
    expect(doc).toContain("parent.postMessage");
    expect(pageDocument("<div>bare</div>", {}, "phone")).toMatch(/^<!doctype html><html><head>[\s\S]*ReactNativeWebView[\s\S]*<body><div>bare<\/div>/);
  });

  it("can't be broken out of by saved state", () => {
    const doc = pageDocument("<p>x</p>", { note: "</script><script>alert(1)</script>" }, "web");
    expect(doc).not.toContain("</script><script>alert(1)");
  });

  it("checks what a page note may hold", () => {
    expect(pageProblem("")).toMatch(/empty/);
    expect(pageProblem("just text")).toMatch(/HTML/);
    expect(pageProblem("<div>ok</div>")).toBeNull();
    expect(pageProblem(`<div>${"x".repeat(400_000)}</div>`)).toMatch(/KB/);
  });

  it("reads text and title for search and previews", () => {
    const html = "<html><head><title>Grocery spend</title><style>p{}</style></head><body><h1>By month</h1><script>var a=1</script><p>Nov &amp; Dec</p></body></html>";
    expect(pageText(html)).toBe("Grocery spend By month Nov & Dec");
    expect(pageTitle(html)).toBe("Grocery spend");
  });

  it("accepts only well-formed messages from the frame", () => {
    expect(stateFromMessage({ hh: "state", state: { a: 1 } })).toEqual({ a: 1 });
    expect(stateFromMessage(JSON.stringify({ hh: "state", state: { b: 2 } }))).toEqual({ b: 2 });
    expect(stateFromMessage({ hh: "state", state: [1] })).toBeNull();
    expect(stateFromMessage({ hh: "other" })).toBeNull();
    expect(stateFromMessage({ hh: "state", state: { big: "x".repeat(MAX_PAGE_STATE_BYTES) } })).toBeNull();
    expect(heightFromMessage({ hh: "height", height: 640 })).toBe(640);
    expect(heightFromMessage("nope")).toBeNull();
    expect(parsePageState('{"a":1}')).toEqual({ a: 1 });
    expect(parsePageState("[1]")).toEqual({});
    expect(parsePageState(null)).toEqual({});
  });
});
