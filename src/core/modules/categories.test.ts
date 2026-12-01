import { describe, expect, it } from "vitest";
import { BROWSER_ORDER, CATEGORY_NAMES, SMALL_CATEGORIES } from "./categories";
import { moduleDefs } from "./registry";
import type { Category } from "./types";

describe("the module browser's groups", () => {
  it("list every module once, in an order of their own", () => {
    expect([...BROWSER_ORDER].sort()).toEqual(moduleDefs.map((def) => def.type).sort());
    expect(new Set(BROWSER_ORDER).size).toBe(BROWSER_ORDER.length);
  });

  it("follow one another in the browser's order of groups", () => {
    const order = Object.keys(CATEGORY_NAMES) as Category[];
    const groupOf = (type: string) => order.indexOf(moduleDefs.find((def) => def.type === type)!.category);
    const groups = BROWSER_ORDER.map(groupOf);
    expect(groups).toEqual([...groups].sort((a, b) => a - b));
  });

  it("have five modules at least, but the small ones, and none without modules", () => {
    for (const category of Object.keys(CATEGORY_NAMES) as Category[]) {
      const least = SMALL_CATEGORIES.includes(category) ? 1 : 5;
      expect(moduleDefs.filter((def) => def.category === category).length, CATEGORY_NAMES[category]).toBeGreaterThanOrEqual(least);
    }
  });
});
