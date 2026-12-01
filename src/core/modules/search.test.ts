import { describe, expect, it } from "vitest";
import { moduleDefs } from "./registry";
import { KEYWORDS, searchModules } from "./search";

const found = (query: string) => searchModules(query).map((def) => def.type);

describe("searching the modules", () => {
  it("finds every module first by its own name", () => {
    for (const def of moduleDefs) expect(found(def.name)[0], def.name).toBe(def.type);
  });

  it("finds by the start of a word, in any case, with or without punctuation", () => {
    expect(found("low")).toEqual(expect.arrayContaining(["filter-lp", "filter-soft-lp"]));
    expect(found("low")[0]).toBe("filter-lp");
    expect(found("LOWPASS")[0]).toBe("filter-lp");
    expect(found("sample hold")[0]).toBe("sample-hold");
    expect(found("s&h")).toEqual(expect.arrayContaining(["sample-hold", "lfo-random"]));
  });

  it("finds by other names, by kind and by what the settings pane says", () => {
    expect(found("vca")).toEqual(["amp"]);
    expect(found("echo")).toEqual(expect.arrayContaining(["fx-delay", "tape-head"]));
    // A word of the name comes before the same word elsewhere: the Reverb before the rooms.
    expect(found("reverb").slice(0, 5)).toEqual(["fx-reverb", "fx-shimmer", "fx-cavern", "fx-room", "fx-hall"]);
    expect(found("oscillator").slice(0, 5)).toEqual(["osc-sine", "osc-tri", "osc-saw", "osc-pulse", "osc-wavetable"]);
    expect(found("shelf")).toContain("eq");
    // A group's name finds what is in it.
    expect(found("modulation")).toEqual(expect.arrayContaining(["env-adsr", "lfo", "lfo-random", "sample-hold"]));
    expect(found("utilities")).toEqual(expect.arrayContaining(["logic-and", "block", "comment"]));
    expect(found("math")).toEqual(expect.arrayContaining(["math-add", "math-sin", "math-constant"]));
    expect(found("analysis")).toEqual(["scope", "value", "pitch-value"]);
  });

  it("needs every word, and finds nothing for nothing", () => {
    expect(found("saw vco")).toEqual(["osc-saw"]);
    expect(found("saw zebra")).toEqual([]);
    expect(found("")).toEqual([]);
    expect(found("  - ")).toEqual([]);
  });

  it("has other names only for modules there are", () => {
    const types = new Set(moduleDefs.map((def) => def.type));
    expect(Object.keys(KEYWORDS).filter((type) => !types.has(type))).toEqual([]);
  });
});
