import { describe, expect, it } from "vitest";
import { noteReading, reading } from "./reading";

describe("a Value's reading", () => {
  it("has fewer decimals the larger the value", () => {
    expect([0.25, 1, -0.5, 60, 440, -1234.56, 99999.4].map(reading)).toEqual(["0.250", "1.000", "-0.500", "60.00", "440.0", "-1235", "99999"]);
  });

  it("goes to powers of ten from a million", () => {
    expect(reading(1234567)).toBe("1.23e+6");
    expect(reading(-5e30)).toBe("-5.00e+30");
  });

  it("gives no sign to what rounds to zero", () => {
    expect(reading(-0.0001)).toBe("0.000");
    expect(reading(-0)).toBe("0.000");
  });
});

describe("a Pitch's reading", () => {
  it("names the note, from C4 at middle C", () => {
    expect([60, 69, 61, 48, 72, 0, 127].map(noteReading)).toEqual(["C4", "A4", "C#4", "C3", "C5", "C-1", "G9"]);
  });

  it("gives the cents off the nearest note", () => {
    expect(noteReading(69.12)).toBe("A4 +12");
    expect(noteReading(68.75)).toBe("A4 -25");
    expect(noteReading(60.004)).toBe("C4");
    expect(noteReading(60.5)).toBe("C#4 -50");
  });

  it("goes below the keyboard too", () => {
    expect(noteReading(-1)).toBe("B-2");
  });
});
