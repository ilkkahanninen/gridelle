import { CATEGORY_NAMES } from "./categories";
import { MODULE_DOCS } from "./docs";
import { moduleDefs } from "./registry";
import type { ModuleDef } from "./types";

/**
 * Other words a module may be looked for by: what synths, Eurorack and other editors call
 * it or what it is used for. The module's name, its kind and its line in the settings pane
 * are searched as well, so these are only what those do not say.
 */
export const KEYWORDS: Readonly<Record<string, string>> = {
  "audio-out": "output speaker dac",
  "audio-in": "input microphone mic adc line",
  keys: "keyboard note midi gate velocity",
  knob: "macro control",
  aux: "button switch",
  scope: "oscilloscope",
  value: "number readout display monitor",
  "pitch-value": "note tuner readout display monitor",
  "osc-sine": "vco oscillator",
  "osc-tri": "vco oscillator triangle",
  "osc-saw": "vco oscillator sawtooth",
  "osc-pulse": "vco oscillator square pwm",
  "osc-wavetable": "vco oscillator",
  string: "waveguide karplus strong pluck guitar harp physical",
  pipe: "waveguide clarinet reed wind woodwind breath physical",
  noise: "white",
  "sample-player": "sampler one-shot",
  "sample-head": "scrub",
  "sample-recorder": "looper record overdub",
  "tape-head": "delay echo",
  "sample-grains": "granular",
  "sample-hold": "s&h random",
  "env-adsr": "envelope eg contour",
  "env-ar": "envelope eg",
  "env-ad": "envelope eg decay",
  follower: "envelope follower",
  lfo: "modulation vibrato tremolo",
  "lfo-random": "s&h sample hold",
  clock: "tempo bpm",
  arpeggiator: "arp",
  sequencer: "seq step",
  "pitch-transpose": "octave semitone",
  "pitch-glide": "portamento slew",
  "pitch-quantize": "scale",
  "filter-lp": "lpf vcf lowpass",
  "filter-hp": "hpf highpass",
  "filter-bp": "bpf bandpass",
  "filter-notch": "band reject",
  "filter-allpass": "phase",
  "filter-ladder": "lpf moog lowpass",
  "filter-resonator": "vcf ring",
  "filter-soft-lp": "lpf lowpass",
  "filter-soft-hp": "hpf highpass",
  eq: "equalizer equaliser bass treble",
  crossover: "band multiband linkwitz riley",
  "crossover-3": "band multiband linkwitz riley",
  "shaper-soft": "distortion overdrive saturation",
  "shaper-hard": "distortion clipper",
  "shaper-fold": "folder",
  "shaper-cheby": "waveshaper",
  "shaper-rectify": "distortion",
  "shaper-crush": "lofi decimate",
  "fx-delay": "echo",
  "fx-reverb": "space",
  "fx-shimmer": "reverb octave pitch shifter",
  "fx-chorus": "ensemble",
  "fx-cavern": "reverb",
  "fx-room": "reverb",
  "fx-hall": "reverb",
  "math-constant": "offset",
  "math-scale": "attenuverter offset",
  "math-smooth": "slew lag",
  "math-crossfade": "blend",
  "math-subtract": "minus difference",
  "math-divide": "division ratio quotient",
  "math-modulo": "mod wrap remainder",
  "math-round": "integer whole floor steps",
  "math-clamp": "clip limit range",
  "math-power": "exponent pow curve",
  "math-sin": "sine cosine phase trigonometry waveshaper",
  amp: "vca gain volume",
  attenuator: "gain volume",
  mixer: "sum",
  pan: "panner panning balance stereo autopan placement",
  "stereo-split": "stereo splitter separate mid side",
  "stereo-join": "stereo merge combine",
  "ms-join": "stereo mid side merge width",
  compressor: "dynamics",
  limiter: "dynamics",
  comment: "note label text annotation",
  block: "subpatch submodule macro",
};

/** The words of a text, in lower case without accents: "Low-pass" is "low" and "pass". */
const parts = (text: string): string[] =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9&]+/)
    .filter(Boolean);

/** A module's words, and them run together, so that "lowpass" finds Low-pass. */
function words(text: string): string[] {
  const split = parts(text);
  return split.length > 1 ? [...split, split.join("")] : split;
}

/** Where a module may match, best first. */
const FIELDS = (def: ModuleDef) => [words(def.name), words(KEYWORDS[def.type] ?? ""), words(CATEGORY_NAMES[def.category]), words(MODULE_DOCS[def.type] ?? "")];
const INDEX = moduleDefs.map((def, order) => ({ def, order, fields: FIELDS(def), name: parts(def.name).join(" ") }));

/**
 * The modules that `query` finds, best first. Every word of it has to start a word of the
 * module's name, of its other names (`KEYWORDS`), of its kind or of its line in the settings
 * pane; a word found in the name counts for more than one found further down, and a module
 * whose name is the query, or starts with it, comes before the rest. Nothing for no query.
 */
export function searchModules(query: string): ModuleDef[] {
  const wanted = parts(query).filter((word, i, all) => all.indexOf(word) === i);
  if (wanted.length === 0) return [];
  const whole = parts(query).join(" ");
  return INDEX.flatMap(({ def, order, fields, name }) => {
    let score = 0;
    for (const word of wanted) {
      const field = fields.findIndex((field) => field.some((w) => w.startsWith(word)));
      if (field < 0) return [];
      score += field;
    }
    // The name itself, then a name that starts with what was typed.
    if (name === whole) score -= 2;
    else if (name.startsWith(whole)) score -= 1;
    return [{ def, order, score }];
  })
    .sort((a, b) => a.score - b.score || a.order - b.order)
    .map(({ def }) => def);
}
