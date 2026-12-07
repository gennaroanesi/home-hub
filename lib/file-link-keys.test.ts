import { describe, expect, it } from "vitest";
import { FILE_LINK_QUERY_MAX, fileLinkQueries } from "./file-link-keys";

const snap = (i: number) => `home/cameras/events/2026-12-07/${String(i).padStart(8, "0")}-655f-4d6a-85de-3a3e9e806be4.jpg`;

describe("fileLinkQueries", () => {
  it("keeps every query under the firewall's 2 KB limit and asks for each key once", () => {
    const keys = Array.from({ length: 38 }, (_, i) => snap(i));
    const qs = fileLinkQueries([...keys, keys[0]]);
    expect(qs.length).toBeGreaterThan(1);
    for (const q of qs) expect(q.length).toBeLessThanOrEqual(FILE_LINK_QUERY_MAX);
    const back = qs.flatMap((q) => new URLSearchParams(q).getAll("key"));
    expect(back).toEqual(keys);
  });

  it("caps a batch at the route's key limit", () => {
    const qs = fileLinkQueries(Array.from({ length: 5 }, (_, i) => `home/a/${i}`), 10_000, 2);
    expect(qs.map((q) => new URLSearchParams(q).getAll("key").length)).toEqual([2, 2, 1]);
  });

  it("gives an over-long key a request of its own and nothing for no keys", () => {
    const long = `home/attachments/${"x".repeat(2000)}`;
    expect(fileLinkQueries([long, "home/a/b"])).toHaveLength(2);
    expect(fileLinkQueries([])).toEqual([]);
  });
});
