import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAX_PAGES } from "../../core/model/types";

const css = readFileSync(new URL("../../App.css", import.meta.url), "utf8");
const canvasCss = readFileSync(new URL("../canvas/canvas.css", import.meta.url), "utf8");

/** A colour as its sRGB channels, 0 to 255; a #rrggbb string or the channels themselves. */
type Colour = string | number[];
const channels = (colour: Colour) => (typeof colour === "string" ? [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16)) : colour);

const luminance = (colour: Colour) => {
  const [r, g, b] = channels(colour).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** What `color-mix(in srgb, a share, b)` gives: the channels as they are written, mixed. */
const mix = (a: Colour, share: number, b: Colour) => channels(a).map((channel, i) => channel * share + channels(b)[i] * (1 - share));

/** WCAG contrast ratio of two colours. */
const contrast = (a: Colour, b: Colour) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const pages = [...css.matchAll(/\.page-color-(\d) \{ --page: (#[0-9a-f]{6}); --page-ink: (#[0-9a-f]{6}); \}/g)].map(
  ([, index, fill, ink]) => ({ index: Number(index), fill, ink }),
);
const variable = (name: string) => css.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))![1];

/** Every module's tile: the tile colour tinted with the module's own, as canvas.css does. */
const tint = Number(canvasCss.match(/--tile-tint: color-mix\(in srgb, var\(--category\) (\d+)%, var\(--tile\)\);/)![1]) / 100;
const tiles = [...css.matchAll(/\.category-([a-z]+) \{ --category: (#[0-9a-f]{6}); \}/g)].map(([, category, colour]) => ({
  category,
  tile: mix(colour, tint, variable("tile")),
}));

describe("knob page colours", () => {
  it("has one for every page a patch can have", () => {
    expect(pages.map((p) => p.index)).toEqual(Array.from({ length: MAX_PAGES }, (_, i) => i));
    expect(new Set(pages.map((p) => p.fill)).size).toBe(MAX_PAGES);
  });

  it.each(pages)("page $index: the knob number reads on its badge", ({ fill, ink }) => {
    expect(contrast(fill, ink)).toBeGreaterThan(4.5);
  });

  it("knows every module's tile", () => {
    expect(tint).toBeGreaterThan(0);
    expect(tiles.length).toBeGreaterThanOrEqual(11);
  });

  it.each(pages)("page $index: the badge stands out from every module's tile and from the dock", ({ fill }) => {
    for (const { category, tile } of tiles) expect(contrast(fill, tile), category).toBeGreaterThan(3);
    expect(contrast(fill, variable("chrome"))).toBeGreaterThan(3);
  });
});
