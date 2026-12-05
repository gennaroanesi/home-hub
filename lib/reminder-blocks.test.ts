import { describe, expect, it } from "vitest";
import { composeRequest, finishComposed, parseBlocks, resolveBlockInput, verbatimText, type GatheredBlock } from "./reminder-blocks";

describe("reminder blocks", () => {
  it("reads stored blocks, dropping junk and making ids unique", () => {
    expect(parseBlocks(null)).toEqual([]);
    expect(parseBlocks("nope")).toEqual([]);
    const b = parseBlocks(JSON.stringify([{ id: "a", title: "A" }, { id: "a", tool: "get_week_plan" }, { title: "" }, 5]));
    expect(b.map((x) => [x.id, x.title, x.tool])).toEqual([
      ["a", "A", null],
      ["a_", "get_week_plan", "get_week_plan"],
    ]);
  });

  it("fills dates in a tool's input", () => {
    expect(resolveBlockInput({ startDate: "{{today}}", endDate: "{{ today+3 }}", nested: ["{{today-1}}"], n: 2 }, "2026-12-30")).toEqual({
      startDate: "2026-12-30",
      endDate: "2027-01-02",
      nested: ["2026-12-29"],
      n: 2,
    });
  });

  it("asks Janet with the sections, and puts verbatim text in exactly", () => {
    const gathered: GatheredBlock[] = [
      { block: { id: "w", title: "Weather", tool: "get_weather_briefing", instructions: "One line" }, data: { available: true, metar: { tempF: 70 } } },
      { block: { id: "m", title: "Money", tool: "get_money_brief", verbatim: true }, data: { lines: ["⚠️ Joint may drop to $500 Dec 12"], text: "⚠️ Joint may drop to $500 Dec 12" } },
      { block: { id: "x", title: "Broken", tool: "list_tasks" }, error: "boom" },
    ];
    const ask = composeRequest({ name: "Morning summary", prompt: "Warm and short.", today: "2026-12-06", blocks: gathered });
    expect(ask).toContain("Instructions:\nWarm and short.");
    expect(ask).toContain("### 1. Weather\nHow: One line\nData (get_weather_briefing):");
    expect(ask).toContain("[[m]]");
    expect(ask).toContain("(Couldn't load: boom)");

    const done = finishComposed("*Good morning*\n\n*Money*\n[[m]]\n\nPUSH: 70°F · money heads-up", gathered);
    expect(done).toEqual({ text: "*Good morning*\n\n*Money*\n⚠️ Joint may drop to $500 Dec 12", push: "70°F · money heads-up" });
    // Janet forgot the placeholder: the exact text goes at the end under its title.
    expect(finishComposed("*Good morning*", gathered)?.text).toBe("*Good morning*\n\n*Money*\n⚠️ Joint may drop to $500 Dec 12");
    expect(finishComposed("SKIP", gathered)).toBeNull();
    expect(finishComposed("  ", gathered)).toBeNull();
    expect(verbatimText({ lines: ["a", "b"] })).toBe("a\nb");
  });
});
