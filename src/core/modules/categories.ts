import type { Category } from "./types";

/** What the module browser calls each kind of module, in the order it lists them. */
export const CATEGORY_NAMES: Record<Category, string> = {
  io: "In / Out",
  sample: "Sample",
  oscillator: "Oscillator",
  envelope: "Envelope",
  lfo: "LFO",
  filter: "Filter",
  shaper: "Shaper",
  level: "Level & Mix",
  pitch: "Pitch",
  random: "Random",
  fx: "Delay & FX",
  math: "Math",
  logic: "Logic",
  sequence: "Sequence",
  comment: "Comment",
};
