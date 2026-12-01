import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { choosable, flatOptions, groupHolding, labelOf, nextRow, startRow, stepValue, type MenuItem } from "./menuModel";

const items: MenuItem[] = [
  { heading: "In this patch" },
  { value: "0", label: "A: a sound" },
  { value: "1", label: "B: a tape", disabled: true },
  { heading: "Wavetables" },
  { label: "Basic", options: [{ value: "bank:sine", label: "Sine" }, { value: "bank:saw", label: "Saw" }] },
  { label: "Vocal", options: [{ value: "bank:aah", label: "Aah" }] },
];

describe("a dropdown's list", () => {
  it("lists its options in the order shown, a group's where the group is", () => {
    expect(flatOptions(items).map((o) => o.value)).toEqual(["0", "1", "bank:sine", "bank:saw", "bank:aah"]);
    expect(choosable(items)).toEqual(["0", "bank:sine", "bank:saw", "bank:aah"]);
    expect(labelOf(items, "bank:saw")).toBe("Saw");
    expect(labelOf(items, "nothing")).toBeUndefined();
    expect(groupHolding(items, ["bank:aah"])?.label).toBe("Vocal");
    expect(groupHolding(items, ["0"])).toBeUndefined();
  });

  it("steps round from the end to the start, and back", () => {
    const order = choosable(items);
    expect(stepValue(order, "bank:sine", 1)).toBe("bank:saw");
    expect(stepValue(order, "bank:aah", 1)).toBe("0");
    expect(stepValue(order, "0", -1)).toBe("bank:aah");
    // A value it does not have (a disabled one, or one held elsewhere) steps to an end.
    expect(stepValue(order, "1", 1)).toBe("0");
    expect(stepValue(order, "1", -1)).toBe("bank:aah");
    expect(stepValue([], "0", 1)).toBeUndefined();
    // Two options: either arrow is the other.
    expect(stepValue(["poly", "mono"], "poly", -1)).toBe("mono");
  });

  it("moves with the keys past headings and what cannot be chosen, round the list", () => {
    expect(nextRow(items, 1, 1)).toBe(4);
    expect(nextRow(items, 4, -1)).toBe(1);
    expect(nextRow(items, 5, 1)).toBe(1);
    expect(nextRow(items, 1, -1)).toBe(5);
    expect(nextRow(items, -1, 1)).toBe(1);
    expect(nextRow(items, items.length, -1)).toBe(5);
    expect(nextRow([{ heading: "Nothing" }], 0, 1)).toBe(0);
  });

  it("opens on what is chosen, or on the group that holds it", () => {
    expect(startRow(items, ["0"])).toBe(1);
    expect(startRow(items, ["3", "bank:aah"])).toBe(5);
    expect(startRow(items, ["nothing"])).toBe(1);
  });
});

describe("the editor's dropdowns", () => {
  it("are all this one, not the system's", () => {
    const ui = join(import.meta.dirname, "..");
    const native = (readdirSync(ui, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".tsx"))
      .filter((file) => readFileSync(join(ui, file), "utf8").includes("<select"));
    expect(native).toEqual([]);
  });
});
