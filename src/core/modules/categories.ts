import type { Category } from "./types";

/**
 * The module browser's groups, by what a module is for while patching: the Organelle
 * itself, what makes sound, what moves settings, what plays notes, what shapes sound, and
 * the glue, and what the editor shows of a signal. In the order the browser lists them.
 * Each has five modules at least, but Analysis (`SMALL_CATEGORIES`).
 */
export const CATEGORY_NAMES: Record<Category, string> = {
  organelle: "Organelle",
  source: "Sources",
  sample: "Samples",
  modulation: "Modulation",
  notes: "Notes",
  filter: "Filters",
  distortion: "Distortion",
  effect: "Effects",
  level: "Level & Mix",
  math: "Math",
  utility: "Utilities",
  analysis: "Analysis",
};

/**
 * The groups allowed fewer than five modules: Analysis, with what the editor shows of a
 * signal and nothing else, is a group of its own however few it holds.
 */
export const SMALL_CATEGORIES: readonly Category[] = ["analysis"];

/**
 * Every module type once, group by group, in the order the browser shows them; the
 * registry's own order is where each was added.
 */
export const BROWSER_ORDER: readonly string[] = [
  // Organelle
  "keys", "knob", "aux", "audio-in", "audio-out",
  // Sources
  "osc-sine", "osc-tri", "osc-saw", "osc-pulse", "osc-wavetable", "string", "pipe", "noise",
  // Samples
  "sample-player", "sample-head", "sample-recorder", "tape-head", "sample-grains",
  // Modulation
  "env-adsr", "env-ar", "env-ad", "lfo", "lfo-random", "sample-hold", "follower", "math-smooth",
  // Notes
  "clock", "sequencer", "arpeggiator", "pitch-transpose", "pitch-glide", "pitch-quantize",
  // Filters
  "filter-lp", "filter-hp", "filter-bp", "filter-notch", "filter-allpass", "filter-ladder", "filter-resonator", "filter-soft-lp", "filter-soft-hp", "eq", "crossover", "crossover-3",
  // Distortion
  "shaper-soft", "shaper-hard", "shaper-fold", "shaper-cheby", "shaper-rectify", "shaper-crush",
  // Effects
  "fx-delay", "fx-reverb", "fx-shimmer", "fx-chorus", "fx-phaser", "fx-cavern", "fx-room", "fx-hall",
  // Level & Mix
  "amp", "attenuator", "mixer", "pan", "stereo-split", "stereo-join", "ms-join", "compressor", "limiter",
  // Math
  "math-add", "math-subtract", "math-multiply", "math-divide", "math-modulo", "math-constant", "math-scale", "math-crossfade",
  "math-abs", "math-round", "math-min", "math-max", "math-clamp", "math-power", "math-sin",
  // Utilities
  "logic-compare", "logic-and", "logic-or", "logic-not", "logic-toggle", "logic-divider", "block", "comment",
  // Analysis
  "scope", "value", "pitch-value",
];
