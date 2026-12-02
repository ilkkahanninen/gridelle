import { SAMPLE_PARAM, SAMPLE_SLOTS, sampleLetter } from "../model/types";
import type { Category, ModuleDef, ParamDef, PortDef } from "./types";

const level = (id = "level", label = "Level", max = 2, def = 1): ParamDef => ({
  id,
  label,
  min: 0,
  max,
  default: def,
  curve: "lin",
});

/** A setting that picks one of `options`; its value is the option's index. */
const choice = (id: string, label: string, options: string[], def = 0): ParamDef => ({
  id,
  label,
  min: 0,
  max: options.length - 1,
  default: def,
  curve: "lin",
  step: 1,
  options,
});

const pitchInput: PortDef = { id: "pitch", label: "Pitch", hint: "pitch", precord: "pitch" };
const audioInput: PortDef = { id: "in", label: "In", hint: "audio" };
const audioOutput: PortDef = { id: "out", label: "Out", hint: "audio" };
/**
 * A Mod input, with the knob that says how far it moves what it modulates: the input
 * `target`, or, on an oscillator, the pitch or the level as its mode says. It rests at 0.
 */
const modInput = (amount: string, target?: string): PortDef => ({
  id: "mod",
  label: "Modulation",
  hint: "mod",
  param: amount,
  ...(target ? { modulates: target } : {}),
});

/** How tall a rows tile is for this many inputs: two rows to a cell, under a half-cell header. */
const rowsHeight = (inputs: PortDef[]) => Math.ceil((inputs.length + 1) / 2);

/**
 * The input of a setting, Eurorack style: the knob scales what is patched in, and with
 * nothing patched the input rests at 1, so the knob alone sets the value.
 */
const settingInput = (param: string, label: string): PortDef => ({ id: param, label, hint: "mod", param, unpatched: 1 });

/**
 * The two outputs of a modulation source: the wave itself, between -1 and 1, and the same
 * wave between 0 and 1, for the inputs that multiply a setting.
 */
const modOutputs: PortDef[] = [
  { id: "out", label: "Out", hint: "mod" },
  { id: "uni", label: "0–1", hint: "mod" },
];

// Two decimals, or the slow end would read "0 Hz".
const lfoRate: ParamDef = { id: "rate", label: "Rate", min: 0.02, max: 50, default: 2, curve: "exp", unit: "Hz", decimals: 2 };

/**
 * Tune and Fine, as every pitched oscillator has them. An oscillator sounds an octave below
 * the note it is given (`ge-osc-mod`): at Tune 0 middle C on the keys plays C3.
 */
const tuning: ParamDef[] = [
  { id: "tune", label: "Tune", min: -36, max: 36, default: 0, curve: "lin", unit: "st", step: 1 },
  { id: "fine", label: "Fine tune", short: "Fine", min: -100, max: 100, default: 0, curve: "lin", unit: "ct" },
];

/**
 * What an oscillator does with its Mod input, in the order `ge-osc-mod` numbers them.
 * At full Depth a mod signal of 1 shifts the frequency by 8 times itself (linear),
 * bends the pitch by 48 semitones (exponential) or doubles the level (AM). Not zero by
 * default, so that a cable patched into Mod is heard straight away.
 */
const modulation: ParamDef[] = [
  { id: "depth", label: "Modulation", short: "Mod", min: 0, max: 1, default: 0.25, curve: "lin" },
  choice("mode", "Modulation mode", ["Linear FM", "Exponential FM", "AM"]),
];

/**
 * What a synced oscillator does with the jump at each restart, in the order `ge-sync-blep`
 * numbers them: smooth it as the Saw's own wrap is (two samples later), or leave it.
 */
export const SYNC_MODES = ["Band-limited", "Plain"];
/** The id of the oscillators' sync choice. Only an oscillator's synced abstraction (`syncPd`) does anything with it. */
export const SYNC_MODE_PARAM = "syncmode";
/** The id of the oscillators' Sync input: a cable there makes the module run its `syncPd`. */
export const SYNC_INPUT = "sync";
/** The id of the Aux module's Latched output: a cable from it makes the LED show it. */
export const AUX_LATCHED = "latched";

/** Restarts the cycle wherever it rises through 0: from a gate, or from another oscillator. */
const syncInput: PortDef = { id: SYNC_INPUT, label: "Sync", hint: "gate" };

/** Inputs between Fine and Mod, with their settings, are the oscillator's own (the Pulse's width). */
const oscillator = (type: string, name: string, own: { inputs: PortDef[]; params: ParamDef[] } = { inputs: [], params: [] }): ModuleDef => {
  const inputs = [pitchInput, settingInput("tune", "Tune"), settingInput("fine", "Fine tune"), ...own.inputs, modInput("depth"), syncInput];
  return {
    type,
    name,
    category: "source",
    width: 2,
    height: rowsHeight(inputs),
    layout: "rows",
    inputs,
    outputs: [audioOutput],
    params: [...tuning, ...own.params, ...modulation, choice(SYNC_MODE_PARAM, "Sync", SYNC_MODES)],
    pd: `ge-${type}`,
    syncPd: `ge-${type}-sync`,
  };
};

/**
 * The filters differ only in what they let through; they share inputs and settings. Each
 * follows the played key by Tracking: the voice's pitch (the keyboard's outside the voices)
 * comes in at a first inlet of its own, and Tracking x (pitch - 60) semitones is added to
 * the cutoff, so at 100 % an octave up doubles it and middle C leaves it as set.
 */
const filter = (
  type: string,
  name: string,
  { res = true, outputs = [audioOutput] }: { res?: boolean; outputs?: PortDef[] } = {},
): ModuleDef => {
  const resonance: ParamDef = { id: "res", label: "Resonance", short: "Res", min: 0, max: 1, default: 0.2, curve: "lin" };
  // The Cutoff input multiplies the frequency; Mod adds to it in semitones, by its own knob.
  const inputs = [
    audioInput,
    settingInput("cutoff", "Cutoff"),
    modInput("mod", "cutoff"),
    ...(res ? [settingInput("res", "Resonance")] : []),
    settingInput("tracking", "Tracking"),
  ];
  return {
    type,
    name,
    category: "filter",
    width: 2,
    height: rowsHeight(inputs),
    layout: "rows",
    voiceInlets: ["pitch"],
    inputs,
    outputs,
    params: [
      { id: "cutoff", label: "Cutoff", min: 20, max: 18000, default: 1200, curve: "exp", unit: "Hz" },
      // Semitones of cutoff sweep per unit of the mod input.
      { id: "mod", label: "Modulation", short: "Mod", min: -96, max: 96, default: 36, curve: "lin", unit: "st" },
      ...(res ? [resonance] : []),
      // How far the cutoff follows the key: 0 not at all, 100 % a semitone for a semitone.
      { id: "tracking", label: "Tracking", short: "Track", min: 0, max: 100, default: 0, curve: "lin", unit: "%" },
    ],
    pd: `ge-${type}`,
  };
};

/**
 * A shaper: its settings in the order of their rows. Each has an input of its own, except
 * Mod, whose input is the Mod input and moves the setting before it, and choices, which
 * have none.
 */
const shaper = (type: string, name: string, params: ParamDef[]): ModuleDef => {
  const rows = params.filter((p) => !p.options);
  const inputs = [audioInput, ...rows.map((p, i) => (p.id === "mod" ? modInput("mod", rows[i - 1].id) : settingInput(p.id, p.label)))];
  return {
    type,
    name,
    category: "distortion",
    width: 2,
    height: rowsHeight(inputs),
    layout: "rows",
    inputs,
    outputs: [audioOutput],
    params,
    pd: `ge-${type}`,
  };
};

/**
 * The shapers that are driven harder for more effect: Drive is the gain before the
 * shaping, and Mod is how many dB a mod signal of 1 adds to it (`ge-drive`).
 */
const driven = (
  type: string,
  name: string,
  drive: Pick<ParamDef, "label" | "max" | "default">,
  extra: ParamDef[] = [],
): ModuleDef =>
  shaper(type, name, [
    { id: "drive", min: 0, curve: "lin", unit: "dB", ...drive },
    { id: "mod", label: "Modulation", short: "Mod", min: -36, max: 36, default: 12, curve: "lin", unit: "dB" },
    ...extra,
  ]);

/** A module that turns one pitch into another. Its Pitch input follows the played note. */
const pitchModule = (type: string, name: string, inputs: PortDef[], params: ParamDef[]): ModuleDef => ({
  type,
  name,
  category: "notes",
  width: 2,
  height: rowsHeight([pitchInput, ...inputs]),
  layout: "rows",
  inputs: [pitchInput, ...inputs],
  outputs: [{ id: "out", label: "Out", hint: "pitch" }],
  params,
  pd: `ge-${type}`,
});

/** A signal of any kind going in or out of a math or logic module. */
const anyOutput: PortDef = { id: "out", label: "Out", hint: "mod" };
const anyInput = (id: string, label: string): PortDef => ({ id, label, hint: "mod" });
const gateOutput: PortDef = { id: "out", label: "Out", hint: "gate" };
const gateInput = (id: string, label: string): PortDef => ({ id, label, hint: "gate" });

/** A module with no knobs, one cell big: its ports and nothing else. */
const operator = (type: string, name: string, category: Category, inputs: PortDef[], output: PortDef): ModuleDef => ({
  type,
  name,
  category,
  width: 1,
  height: 1,
  inputs,
  outputs: [output],
  params: [],
  pd: `ge-${type}`,
});

/** A math or logic module with knobs: rows, each knob beside the input it belongs to. */
const calculator = (
  type: string,
  name: string,
  category: Category,
  inputs: PortDef[],
  output: PortDef,
  params: ParamDef[],
): ModuleDef => ({
  type,
  name,
  category,
  width: 2,
  height: rowsHeight(inputs),
  layout: "rows",
  inputs,
  outputs: [output],
  params,
  pd: `ge-${type}`,
});

/**
 * One output for both channels (`PortDef.stereo`): the abstraction's left and right outlets.
 * In a mono patch it gives its left.
 */
const stereoOutputs: PortDef[] = [{ id: "out", label: "Out", hint: "audio", stereo: true }];
/** One input for both channels: a mono signal reaches both. */
const stereoInput: PortDef = { id: "in", label: "In", hint: "audio", stereo: true };

/** An effect: its settings in the order of their rows, each with an input of its own. */
const effect = (type: string, name: string, params: ParamDef[], outputs: PortDef[] = [audioOutput]): ModuleDef => {
  const inputs = [audioInput, ...params.map((p) => settingInput(p.id, p.label))];
  return {
    type,
    name,
    category: "effect",
    width: 2,
    height: rowsHeight(inputs),
    layout: "rows",
    inputs,
    outputs,
    params,
    pd: `ge-${type}`,
  };
};

/**
 * The Reverb's algorithms, in the order of its choice (a saved patch keeps the index), each
 * an abstraction of its own with the same inlets and receivers:
 * - Schroeder, Gridelle's own: four delays that feed themselves through a low-pass (Damping),
 *   their length Size, then two all-passes a side;
 * - Room, Hall and Cavern, Pd's own from its `extra` folder: `rev2~` the light one with four
 *   delays, `rev3~` with sixteen the densest and heaviest, `rev1~` a row of all-pass delays
 *   growing to a second and a half, so it echoes and cannot ring for less than 2.5 s.
 */
const REVERB_ALGORITHMS = ["Schroeder", "Room", "Hall", "Cavern"];
const [SCHROEDER, ROOM, HALL] = [0, 1, 2];
const reverbParams = [
  { ...level("size", "Size", 1, 0.5), onlyWhen: { param: "algorithm", values: [SCHROEDER] } },
  // The time to fall 60 dB. Each algorithm keeps to its own range (the Cavern's starts at 2.5 s).
  { id: "decay", label: "Decay", min: 0.1, max: 40, default: 2, curve: "exp", unit: "s" },
  { ...level("damp", "Damping", 1, 0.3), short: "Damp", onlyWhen: { param: "algorithm", values: [SCHROEDER, ROOM, HALL] } },
  // The frequency above which Pd's reverbs damp.
  { id: "tone", label: "Tone", min: 500, max: 12000, default: 3000, curve: "exp", unit: "Hz", onlyWhen: { param: "algorithm", values: [ROOM, HALL] } },
  level("mix", "Mix", 1, 0.3),
] satisfies ParamDef[];
const reverb: ModuleDef = {
  ...effect("fx-reverb", "Reverb", reverbParams, stereoOutputs),
  params: [choice("algorithm", "Algorithm", REVERB_ALGORITHMS), ...reverbParams],
  variants: { param: "algorithm", pd: ["ge-fx-reverb", "ge-fx-reverb-room", "ge-fx-reverb-hall", "ge-fx-reverb-cavern"] },
};

/** The rate of an effect's own LFO. */
const sweepRate = (def: number): ParamDef => ({ id: "rate", label: "Rate", min: 0.02, max: 20, default: def, curve: "exp", unit: "Hz", decimals: 2 });

/**
 * Which of the patch's samples a module works on. The value is built into the patch: the
 * abstraction gets it as its second argument and names its table with it.
 */
const sampleChoice: ParamDef = {
  ...choice(SAMPLE_PARAM, "Sample", Array.from({ length: SAMPLE_SLOTS }, (_, slot) => sampleLetter(slot))),
  argument: true,
};

/** The widths of a Scope's picture, in milliseconds, in the order of its Time choice. */
export const SCOPE_TIMES = [5, 20, 100, 500, 2000];
/** The heights of a Scope's picture, either side of zero, after "Dynamic" in its Range choice. */
export const SCOPE_RANGES = [0.1, 1, 10, 100];
/**
 * The Range choice that fits the picture to everything seen since it was chosen or reset:
 * the default and listed first, but the last index, after the fixed heights, since a saved
 * patch keeps the index.
 */
export const SCOPE_HOLD = SCOPE_RANGES.length + 1;

/** The steps of a Sequencer, and the tune they play until they are set: semitones from the note. */
const SEQUENCER_STEPS = [0, 12, 7, 12, 3, 12, 7, 10];
/**
 * The note value of a Clock's tick, in the order `ge-clock` numbers them. A beat is a
 * quarter note, so these are 1/4, 1/2, 1, 2, 4, 8, 1.5, 3 and 6 ticks to a beat.
 */
const CLOCK_DIVISIONS = ["1/1", "1/2", "1/4", "1/8", "1/16", "1/32", "1/4 triplet", "1/8 triplet", "1/16 triplet"];

/** Inputs of the mixer's abstraction; the editor shows only as many as are in use. */
export const MIXER_INPUTS = 8;
const mixerChannels = Array.from({ length: MIXER_INPUTS }, (_, i) => i + 1);

const DEFS: ModuleDef[] = [
  {
    type: "audio-out",
    name: "Audio Out",
    category: "organelle",
    width: 1,
    height: 2,
    layout: "rows",
    inputs: [stereoInput, settingInput("level", "Level")],
    outputs: [],
    // Low enough that a four-voice chord of full-level oscillators stays under the host's clip at 1.
    params: [level("level", "Level", 1, 0.25)],
    pd: "ge-audio-out",
    place: "outside",
  },
  {
    // The Organelle's audio input. There is one for all voices, so it runs once, outside the
    // voice area: it is heard without a key being held, and a cable from it into the voice
    // area gives every voice the same input.
    type: "audio-in",
    name: "Audio In",
    category: "organelle",
    width: 1,
    height: 1,
    inputs: [],
    outputs: stereoOutputs,
    params: [],
    pd: "ge-audio-in",
    place: "outside",
  },
  {
    // The note being played, as signals to patch from: its pitch, its gate, how hard the
    // key was hit, and where it is on the keyboard (0 at the bottom, 1 at note 127). In the
    // voice area that is the voice's note; outside it the keyboard's: the last key pressed,
    // and a gate that is on while any key is held.
    type: "keys",
    name: "Keys",
    category: "organelle",
    width: 2,
    height: 2,
    inputs: [],
    voiceInlets: ["pitch", "gate", "velocity"],
    outputs: [
      { id: "pitch", label: "Pitch", hint: "pitch" },
      { id: "gate", label: "Gate", hint: "gate" },
      { id: "velocity", label: "Velocity", hint: "mod" },
      { id: "key", label: "Key", hint: "mod" },
    ],
    params: [],
    pd: "ge-keys",
  },
  {
    // The Aux button as gates: Held while it is down, Latched from one press to the next.
    // Every Aux module reads the same button (`AUX_BUTTON_ABSTRACTION`), and with one in it a
    // patch's Aux no longer steps the knob pages.
    type: "aux",
    name: "Aux",
    category: "organelle",
    width: 1,
    height: 1,
    inputs: [],
    outputs: [
      { id: "held", label: "Held", hint: "gate" },
      { id: AUX_LATCHED, label: "Latched", hint: "gate" },
    ],
    params: [],
    pd: "ge-aux",
    aux: true,
  },
  {
    // A setting to put on an Organelle knob, given out as a signal: From + (To - From) x
    // Value x In. Cabled to several settings' inputs, one knob moves them all. At its
    // defaults it gives 1, which is what an input holds with no cable, so cabling one in
    // changes nothing until it is turned. Not ge-knob: that is the knob pages' helper.
    type: "knob",
    name: "Knob",
    category: "organelle",
    width: 1,
    height: 1,
    layout: "rows",
    inputs: [settingInput("value", "Value")],
    outputs: [anyOutput],
    params: [
      { id: "value", label: "Value", min: 0, max: 1, default: 1, curve: "lin", bare: true },
      { id: "from", label: "From", min: -10000, max: 10000, default: 0, curve: "lin", entry: true },
      { id: "to", label: "To", min: -10000, max: 10000, default: 1, curve: "lin", entry: true },
    ],
    pd: "ge-control-knob",
  },
  {
    // Plays its sample from a trigger. Middle C is the sample as recorded. Once plays to
    // the end whatever the key does; Loop goes round.
    type: "sample-player",
    name: "Sample Player",
    category: "sample",
    width: 2,
    height: 3,
    inputs: [
      { id: "trigger", label: "Trigger", hint: "gate", precord: "gate" },
      // With its pre-cord off the sample plays as recorded on every key.
      { id: "pitch", label: "Pitch", hint: "pitch", precord: "pitch", unpatched: 60 },
      settingInput("tune", "Tune"),
      settingInput("start", "Start"),
      settingInput("length", "Length"),
    ],
    outputs: [
      audioOutput,
      { id: "position", label: "Position", hint: "mod" },
      { id: "playing", label: "Playing", hint: "gate" },
    ],
    params: [
      { id: "tune", label: "Tune", min: -36, max: 36, default: 0, curve: "lin", unit: "st", step: 1 },
      level("start", "Start", 1, 0),
      level("length", "Length", 1, 1),
      sampleChoice,
      // In the order of the [r $1-mode] and [r $1-direction] numbers in `ge-sample-player`.
      choice("mode", "Mode", ["Once", "Loop"]),
      choice("direction", "Direction", ["Forward", "Reverse"]),
    ],
    pd: "ge-sample-player",
    layout: "rows",
  },
  {
    // The sample at the position patched in, 0 to 1 and round again: for scrubbing with
    // an LFO, scanning at audio rate, or reading in step with a player's Position.
    type: "sample-head",
    name: "Play Head",
    category: "sample",
    width: 2,
    height: 2,
    inputs: [settingInput("position", "Position"), settingInput("start", "Start")],
    outputs: [audioOutput],
    params: [level("position", "Position", 1, 1), level("start", "Start", 1, 0), sampleChoice],
    pd: "ge-sample-head",
    layout: "rows",
  },
  {
    // Writes its input onto its sample, going round, and gives the tape as it passes: a
    // looper. One for all voices. Record is a knob so that an Organelle knob can play it.
    type: "sample-recorder",
    name: "Recorder",
    category: "sample",
    // Three wide: Record's row also has the Position output's name.
    width: 3,
    height: 2,
    inputs: [audioInput, settingInput("record", "Record"), settingInput("overdub", "Overdub")],
    outputs: [audioOutput, { id: "position", label: "Position", hint: "mod" }],
    params: [
      { id: "record", label: "Record", min: 0, max: 1, default: 1, curve: "lin", step: 1 },
      level("overdub", "Overdub", 1, 0),
      sampleChoice,
      // In the order of the [r $1-mode] numbers in `ge-sample-recorder`.
      choice("mode", "Mode", ["Loop", "Once"]),
    ],
    pd: "ge-sample-recorder",
    mono: true,
    place: "outside",
    layout: "rows",
    sample: "writes",
  },
  {
    // What its sample's Recorder wrote a while ago: with the Recorder, a tape delay whose
    // feedback path is whatever is patched from here back to the Recorder.
    type: "tape-head",
    name: "Tape Head",
    category: "sample",
    width: 2,
    height: 1,
    inputs: [settingInput("delay", "Delay")],
    outputs: [audioOutput],
    params: [{ id: "delay", label: "Delay", min: 2, max: 10000, default: 300, curve: "exp", unit: "ms" }, sampleChoice],
    pd: "ge-tape-head",
    place: "outside",
    layout: "rows",
    sample: "follows",
  },
  {
    // A cloud of short grains from around a place in its sample: four streams that take
    // turns, each grain with its own start, speed and place between left and right.
    type: "sample-grains",
    name: "Grains",
    category: "sample",
    width: 2,
    height: 4,
    inputs: [
      // With its pre-cord off the grains play at the sample's own pitch on every key.
      { id: "pitch", label: "Pitch", hint: "pitch", precord: "pitch", unpatched: 60 },
      settingInput("tune", "Tune"),
      settingInput("position", "Position"),
      settingInput("scatter", "Scatter"),
      settingInput("size", "Size"),
      settingInput("density", "Density"),
      settingInput("width", "Width"),
    ],
    outputs: stereoOutputs,
    params: [
      { id: "tune", label: "Tune", min: -36, max: 36, default: 0, curve: "lin", unit: "st", step: 1 },
      level("position", "Position", 1, 0.5),
      level("scatter", "Scatter", 1, 0.1),
      { id: "size", label: "Size", min: 5, max: 1000, default: 80, curve: "exp", unit: "ms" },
      { id: "density", label: "Density", min: 0.5, max: 100, default: 20, curve: "exp", unit: "/s", decimals: 1 },
      level("width", "Width", 1, 0.5),
      sampleChoice,
      // In the order `ge-grain` takes its last inlet: 0 from the start, 1 behind the recording.
      choice("from", "Position from", ["Start of sample", "Behind the recording"]),
    ],
    pd: "ge-sample-grains",
    layout: "rows",
  },
  {
    // Draws the signal patched into it, in the editor only. Inside the voices it shows
    // the voice of the latest note. Time and Range say how it is drawn.
    type: "scope",
    name: "Scope",
    category: "analysis",
    width: 3,
    height: 2,
    inputs: [anyInput("in", "In 1"), anyInput("in2", "In 2")],
    outputs: [],
    params: [
      choice("time", "Time", SCOPE_TIMES.map((ms) => (ms < 1000 ? `${ms} ms` : `${ms / 1000} s`)), 1),
      {
        ...choice("range", "Range", ["Dynamic", ...SCOPE_RANGES.map((range) => `± ${range}`), "Auto hold"], SCOPE_HOLD),
        // Auto hold, Dynamic, then the fixed heights.
        order: [SCOPE_HOLD, 0, ...SCOPE_RANGES.map((_, i) => i + 1)],
      },
    ],
    pd: "ge-scope",
    mono: true,
    tap: "picture",
  },
  {
    // Shows the signal patched into it as a number, in the editor only: its latest sample,
    // the way a Scope gets it, so inside the voices that of the voice of the latest note.
    type: "value",
    name: "Value",
    category: "analysis",
    width: 2,
    height: 1,
    inputs: [anyInput("in", "In")],
    outputs: [],
    params: [],
    pd: "ge-value",
    mono: true,
    tap: "number",
  },
  {
    // A Value that shows a pitch as the note it names (60 is C4, middle C), with the cents
    // off it. Its input follows the voice's or the keyboard's pitch until a cable comes.
    type: "pitch-value",
    name: "Pitch",
    category: "analysis",
    width: 2,
    height: 1,
    inputs: [{ id: "in", label: "Pitch", hint: "pitch", precord: "pitch" }],
    outputs: [],
    params: [],
    pd: "ge-value",
    mono: true,
    tap: "note",
  },
  oscillator("osc-sine", "Sine"),
  oscillator("osc-tri", "Triangle"),
  oscillator("osc-saw", "Saw"),
  // The output has no DC, so a narrow pulse peaks above 1 (up to 1.9 at the ends of Width).
  // Width is its knob times its input; PWM then adds to it, half a cycle for a signal of 1.
  oscillator("osc-pulse", "Pulse", {
    inputs: [settingInput("width", "Width"), { id: "pwm", label: "Width modulation", hint: "mod", modulates: "width" }],
    params: [{ id: "width", label: "Width", min: 5, max: 95, default: 50, curve: "lin", unit: "%" }],
  }),
  {
    // Plays one cycle of a wavetable and fades to the next: Position goes from the first
    // frame to the last, and Position modulation adds to it, the whole table for a signal
    // of 1. The wavetable is a sample slot's: one of the editor's own, or a sound file cut
    // into cycles. It is read at the level that has only the harmonics the pitch has room for.
    ...oscillator("osc-wavetable", "Wavetable", {
      inputs: [settingInput("position", "Position"), { id: "scan", label: "Position modulation", hint: "mod", modulates: "position" }],
      params: [level("position", "Position", 1, 0), { ...sampleChoice, label: "Wavetable" }],
    }),
    sample: "wavetable",
  },
  {
    // A plucked string, digital waveguide (extended Karplus-Strong), an octave below the note
    // as the oscillators play. A rise of Pluck plucks it with a burst of noise, times
    // Velocity; In excites it too. Runs at block~ 16, so it reaches sr / 19 (2.3 kHz).
    type: "string",
    name: "String",
    category: "source",
    width: 2,
    height: 5,
    layout: "rows",
    inputs: [
      pitchInput,
      settingInput("tune", "Tune"),
      settingInput("fine", "Fine tune"),
      { id: "pluck", label: "Pluck", hint: "gate", precord: "gate" },
      { id: "velocity", label: "Velocity", hint: "mod", precord: "velocity" },
      audioInput,
      settingInput("decay", "Decay"),
      settingInput("damping", "Damping"),
      settingInput("position", "Position"),
    ],
    outputs: [audioOutput],
    params: [
      ...tuning,
      // The fundamental falls 60 dB in this time; with Damping, higher partials sooner.
      { id: "decay", label: "Decay", min: 0.05, max: 20, default: 2, curve: "exp", unit: "s", decimals: 2 },
      { id: "damping", label: "Damping", min: 0, max: 1, default: 0.4, curve: "lin" },
      // Where along the string it is plucked: 0.5 is the middle, where the even harmonics are not.
      { id: "position", label: "Position", short: "Pos", min: 0.02, max: 0.5, default: 0.13, curve: "lin" },
    ],
    pd: "ge-string",
  },
  {
    // A blown pipe with a reed, digital waveguide (as STK's Clarinet), an octave below the
    // note. It sounds while Blow (the key gate, or an envelope) times Pressure is over what
    // the reed needs. Runs at block~ 16, so it reaches sr / 38 (1.16 kHz).
    type: "pipe",
    name: "Pipe",
    category: "source",
    width: 2,
    height: 5,
    layout: "rows",
    inputs: [
      pitchInput,
      settingInput("tune", "Tune"),
      settingInput("fine", "Fine tune"),
      { id: "blow", label: "Blow", hint: "gate", precord: "gate" },
      settingInput("pressure", "Pressure"),
      settingInput("reed", "Reed"),
      settingInput("noise", "Noise"),
      settingInput("tone", "Tone"),
    ],
    outputs: [audioOutput],
    params: [
      ...tuning,
      { id: "pressure", label: "Pressure", min: 0, max: 1.5, default: 0.75, curve: "lin" },
      // Stiffness: a stiffer reed closes less as the pressure across it grows.
      { id: "reed", label: "Reed", min: 0, max: 1, default: 0.5, curve: "lin" },
      { id: "noise", label: "Noise", min: 0, max: 1, default: 0.2, curve: "lin" },
      { id: "tone", label: "Tone", min: 0, max: 1, default: 0.3, curve: "lin" },
    ],
    pd: "ge-pipe",
  },
  {
    type: "noise",
    name: "Noise",
    category: "source",
    width: 1,
    height: 1,
    inputs: [],
    outputs: [audioOutput],
    params: [],
    pd: "ge-noise",
  },
  {
    // Takes a sample of In each time Trig rises above a half, and holds it. Trig follows the
    // key gate, so by default it holds one value for each note.
    type: "sample-hold",
    name: "Sample & Hold",
    category: "modulation",
    width: 2,
    height: 1,
    inputs: [
      { id: "in", label: "In", hint: "mod" },
      { id: "trig", label: "Trigger", hint: "gate", precord: "gate" },
    ],
    outputs: [{ id: "out", label: "Out", hint: "mod" }],
    params: [],
    pd: "ge-sample-hold",
  },
  {
    // Each stage has an input that its knob scales: the time or level in use is knob x input,
    // read when the stage starts (A, D and S at key down, R at key up).
    type: "env-adsr",
    name: "ADSR",
    category: "modulation",
    width: 2,
    height: 3,
    layout: "rows",
    inputs: [
      { id: "gate", label: "Gate", hint: "gate", precord: "gate" },
      settingInput("attack", "Attack"),
      settingInput("decay", "Decay"),
      settingInput("sustain", "Sustain"),
      settingInput("release", "Release"),
    ],
    outputs: [{ id: "out", label: "Out", hint: "mod" }],
    params: [
      { id: "attack", label: "Attack", min: 0.5, max: 5000, default: 5, curve: "exp", unit: "ms" },
      { id: "decay", label: "Decay", min: 1, max: 5000, default: 200, curve: "exp", unit: "ms" },
      { id: "sustain", label: "Sustain", min: 0, max: 1, default: 0.6, curve: "lin" },
      { id: "release", label: "Release", min: 1, max: 10000, default: 300, curve: "exp", unit: "ms" },
    ],
    pd: "ge-env-adsr",
  },
  {
    // The ADSR without its middle: up to 1 in Attack while Gate is on, and down in Release.
    type: "env-ar",
    name: "AR",
    category: "modulation",
    width: 2,
    height: 2,
    layout: "rows",
    inputs: [{ id: "gate", label: "Gate", hint: "gate", precord: "gate" }, settingInput("attack", "Attack"), settingInput("release", "Release")],
    outputs: [{ id: "out", label: "Out", hint: "mod" }],
    params: [
      { id: "attack", label: "Attack", min: 0.5, max: 5000, default: 5, curve: "exp", unit: "ms" },
      { id: "release", label: "Release", min: 1, max: 10000, default: 300, curve: "exp", unit: "ms" },
    ],
    pd: "ge-env-ar",
  },
  {
    // One shot for each rise of Trigger, however long it stays on: up in Attack, down in
    // Decay. With Loop it starts again when it is over, for as long as Trigger is on.
    type: "env-ad",
    name: "AD",
    category: "modulation",
    width: 2,
    height: 2,
    layout: "rows",
    inputs: [{ id: "trig", label: "Trigger", hint: "gate", precord: "gate" }, settingInput("attack", "Attack"), settingInput("decay", "Decay")],
    outputs: [{ id: "out", label: "Out", hint: "mod" }],
    params: [
      { id: "attack", label: "Attack", min: 0.5, max: 5000, default: 2, curve: "exp", unit: "ms" },
      { id: "decay", label: "Decay", min: 1, max: 10000, default: 250, curve: "exp", unit: "ms" },
      // Curved is the envelope squared: a fall that is quick at first, as a struck thing rings.
      choice("shape", "Shape", ["Linear", "Curved"]),
      choice("loop", "Loop", ["Off", "On"]),
    ],
    pd: "ge-env-ad",
  },
  {
    // How loud its input is, as a modulation signal: the rms level, times Level. Smooth is
    // how long it takes to reach each new measurement (Pd's `env~` makes 86 a second).
    type: "follower",
    name: "Follower",
    category: "modulation",
    width: 2,
    height: 2,
    layout: "rows",
    inputs: [audioInput, settingInput("smooth", "Smooth"), settingInput("level", "Level")],
    outputs: [{ id: "out", label: "Out", hint: "mod" }],
    params: [{ id: "smooth", label: "Smooth", min: 5, max: 1000, default: 50, curve: "exp", unit: "ms" }, level("level", "Level", 4)],
    pd: "ge-follower",
  },
  {
    // A rising edge at Reset starts the wave again. It follows the key gate, so each note's
    // LFO starts from the beginning; with that pre-cord switched off it runs free.
    type: "lfo",
    name: "LFO",
    category: "modulation",
    width: 2,
    height: 2,
    layout: "rows",
    inputs: [
      { id: "reset", label: "Reset", hint: "gate", precord: "gate" },
      settingInput("rate", "Rate"),
      settingInput("level", "Level"),
    ],
    outputs: modOutputs,
    params: [
      lfoRate,
      level("level", "Level", 1),
      // In the order `ge-lfo` numbers them. Saw rises, Ramp falls.
      choice("shape", "Shape", ["Sine", "Triangle", "Saw", "Ramp", "Square"]),
    ],
    pd: "ge-lfo",
  },
  {
    // A new random value at every tick of Rate. Smooth is the part of a tick spent gliding
    // to it from the one before: 0 gives steps, 1 a line that never rests.
    type: "lfo-random",
    name: "Random",
    category: "modulation",
    width: 2,
    height: 2,
    layout: "rows",
    inputs: [settingInput("rate", "Rate"), settingInput("smooth", "Smooth"), settingInput("level", "Level")],
    outputs: modOutputs,
    params: [lfoRate, { id: "smooth", label: "Smooth", min: 0, max: 1, default: 0, curve: "lin" }, level("level", "Level", 1)],
    pd: "ge-lfo-random",
  },
  {
    // Ticks at Tempo, each the note value of Division: Out is on for Width of a tick, and Phase rises
    // from 0 to 1 over it. It runs while Run is on and starts from the beginning when Run
    // comes on. Run follows the key gate; with that pre-cord off it rests at 1 and runs free.
    type: "clock",
    name: "Clock",
    category: "notes",
    width: 2,
    height: 2,
    layout: "rows",
    inputs: [
      { id: "run", label: "Run", hint: "gate", precord: "gate", unpatched: 1 },
      settingInput("tempo", "Tempo"),
      settingInput("width", "Width"),
    ],
    outputs: [
      { id: "out", label: "Out", hint: "gate" },
      { id: "phase", label: "Phase", hint: "phase" },
    ],
    params: [
      { id: "tempo", label: "Tempo", min: 20, max: 300, default: 120, curve: "lin", unit: "bpm", step: 1 },
      { id: "width", label: "Width", min: 5, max: 95, default: 50, curve: "lin", unit: "%" },
      choice("division", "Division", CLOCK_DIVISIONS, CLOCK_DIVISIONS.indexOf("1/16")),
    ],
    pd: "ge-clock",
  },
  {
    // Plays the keys held one at a time, at its own Tempo in Division or on the ticks of a
    // Clock patched into Clock (its Phase), and gives the notes to the voices or to another
    // note input. Runs once, before the voices: notes go in at the voice area's Notes input.
    type: "arpeggiator",
    name: "Arpeggiator",
    category: "notes",
    width: 2,
    height: 3,
    layout: "rows",
    inputs: [
      { id: "notes", label: "Notes", hint: "notes", kind: "notes" },
      // A Clock's Phase. -1 with nothing patched tells the abstraction to keep its own Rate.
      { id: "clock", label: "Clock", hint: "phase", unpatched: -1 },
      settingInput("tempo", "Tempo"),
      settingInput("length", "Length"),
      settingInput("octaves", "Octaves"),
    ],
    outputs: [{ id: "notes", label: "Notes", hint: "notes", kind: "notes" }],
    params: [
      { id: "tempo", label: "Tempo", min: 20, max: 300, default: 120, curve: "lin", unit: "bpm", step: 1 },
      { id: "length", label: "Length", min: 5, max: 100, default: 50, curve: "lin", unit: "%" },
      { id: "octaves", label: "Octaves", short: "Oct", min: 1, max: 4, default: 1, curve: "lin", step: 1 },
      choice("division", "Division", CLOCK_DIVISIONS, CLOCK_DIVISIONS.indexOf("1/16")),
      // In the order `ge-arpeggiator` numbers them.
      choice("mode", "Mode", ["Up", "Down", "Up and down", "As played", "Random"]),
      choice("hold", "Hold", ["Off", "On"]),
    ],
    pd: "ge-arpeggiator",
    place: "outside",
  },
  (() => {
    // Goes one step on each time Clock goes on, round and round the first Steps of them.
    // A step is a number of semitones, added to Pitch; Value is the step alone, over 24.
    // Reset goes back to the first step and follows the key gate.
    const steps = SEQUENCER_STEPS.map((_, i) => i + 1);
    const inputs: PortDef[] = [
      gateInput("clock", "Clock"),
      { id: "reset", label: "Reset", hint: "gate", precord: "gate" },
      { ...pitchInput, unpatched: 60 },
      settingInput("steps", "Steps"),
      ...steps.map((n) => settingInput(`step${n}`, `Step ${n}`)),
    ];
    return {
      type: "sequencer",
      name: "Sequencer",
      category: "notes",
      width: 2,
      height: rowsHeight(inputs),
      layout: "rows",
      inputs,
      outputs: [
        { id: "out", label: "Pitch", hint: "pitch" },
        { id: "value", label: "Value", hint: "mod" },
      ],
      params: [
        { id: "steps", label: "Steps", min: 1, max: steps.length, default: steps.length, curve: "lin", step: 1 },
        ...steps.map((n, i): ParamDef => ({
          id: `step${n}`,
          label: `Step ${n}`,
          // "Sequencer 1 -24 st" fits the Organelle's screen with the module's name whole.
          short: `${n}`,
          min: -24,
          max: 24,
          default: SEQUENCER_STEPS[i],
          curve: "lin",
          unit: "st",
          step: 1,
        })),
      ],
      pd: "ge-sequencer",
    } satisfies ModuleDef;
  })(),
  // The pitch modules take and give a pitch as the oscillators do: a note number.
  pitchModule("pitch-transpose", "Transpose", [settingInput("octave", "Octave"), settingInput("semi", "Semitones"), modInput("mod", "semi")], [
    { id: "octave", label: "Octave", min: -4, max: 4, default: 0, curve: "lin", step: 1, unit: "oct" },
    { id: "semi", label: "Semitones", short: "Semi", min: -12, max: 12, default: 0, curve: "lin", step: 1, unit: "st" },
    // Semitones per unit of the mod input: an LFO here is vibrato.
    { id: "mod", label: "Modulation", short: "Mod", min: -24, max: 24, default: 1, curve: "lin", unit: "st" },
  ]),
  // Slides to each new pitch instead of jumping. Time is how long 95 % of the way takes.
  pitchModule("pitch-glide", "Glide", [settingInput("time", "Time")], [
    { id: "time", label: "Time", min: 1, max: 5000, default: 80, curve: "exp", unit: "ms" },
  ]),
  // Snaps a pitch to the nearest note of a scale. What comes in at Mod is added first,
  // Range semitones for a signal of 1, so an LFO or Random plays notes of the scale.
  pitchModule("pitch-quantize", "Quantizer", [modInput("mod", "pitch")], [
    { id: "mod", label: "Range", min: -48, max: 48, default: 12, curve: "lin", unit: "st" },
    choice("root", "Root", ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]),
    // In the order of the tables in `ge-pitch-quantize`.
    choice("scale", "Scale", ["Chromatic", "Major", "Minor", "Major pentatonic", "Minor pentatonic", "Dorian", "Blues", "Whole tone"], 1),
  ]),
  filter("filter-lp", "Low-pass"),
  filter("filter-hp", "High-pass"),
  filter("filter-bp", "Band-pass"),
  filter("filter-notch", "Notch"),
  // Lets every frequency through at full level and only turns its phase, by half a cycle at
  // Cutoff. Mixed with its input it makes a notch there: the stage a phaser is built from.
  filter("filter-allpass", "All-pass"),
  // The filters below wrap objects of Pd itself, for other flavours of the same jobs.
  // Pd's `bob~`, a simulation of the Moog ladder: it saturates, and from a Res of about 0.9
  // it sings by itself at its cutoff. In Pd before 0.52, which the Organelle has, `bob~`
  // gives the first of its four stages: 6 dB an octave above the cutoff, not 24.
  filter("filter-ladder", "Ladder"),
  // Pd's `vcf~`: a filter that rings at its frequency, with a band-pass and a low-pass output.
  filter("filter-resonator", "Resonator", {
    outputs: [
      { id: "out", label: "Band", hint: "audio" },
      { id: "low", label: "Low", hint: "audio" },
    ],
  }),
  // The gentle 6 dB an octave of Pd's `lop~` and `hip~`, with no resonance.
  filter("filter-soft-lp", "Soft Low-pass", { res: false }),
  filter("filter-soft-hp", "Soft High-pass", { res: false }),
  {
    // Tone in three bands: a low shelf, a peak and a high shelf ("cookbook" biquads on Pd's
    // biquad~, the shelves at slope 1). A setting is its knob times its input, read every
    // 10 ms: the coefficients are worked out with expr when one changes, not per sample.
    type: "eq",
    name: "EQ",
    category: "filter",
    width: 2,
    height: 5,
    layout: "rows",
    inputs: [
      audioInput,
      settingInput("low", "Low"),
      settingInput("lowfreq", "Low frequency"),
      settingInput("mid", "Mid"),
      settingInput("midfreq", "Mid frequency"),
      settingInput("width", "Width"),
      settingInput("high", "High"),
      settingInput("highfreq", "High frequency"),
    ],
    outputs: [audioOutput],
    params: [
      { id: "low", label: "Low", min: -18, max: 18, default: 0, curve: "lin", unit: "dB", decimals: 1 },
      { id: "lowfreq", label: "Low frequency", short: "Low f", min: 20, max: 1000, default: 200, curve: "exp", unit: "Hz" },
      { id: "mid", label: "Mid", min: -18, max: 18, default: 0, curve: "lin", unit: "dB", decimals: 1 },
      { id: "midfreq", label: "Mid frequency", short: "Mid f", min: 100, max: 10000, default: 1000, curve: "exp", unit: "Hz" },
      // Of the peak, in octaves between the points where it is half its height in dB.
      { id: "width", label: "Width", min: 0.1, max: 4, default: 1, curve: "exp", unit: "oct", decimals: 2 },
      { id: "high", label: "High", min: -18, max: 18, default: 0, curve: "lin", unit: "dB", decimals: 1 },
      { id: "highfreq", label: "High frequency", short: "High f", min: 1000, max: 18000, default: 4000, curve: "exp", unit: "Hz" },
    ],
    pd: "ge-eq",
  },
  {
    // A Linkwitz-Riley crossover of 24 dB an octave: Low and High are each two Butterworth
    // biquads at Cutoff, and add up to the input at its level (an all-pass). Cutoff, its
    // knob times its input, is read every 10 ms, as the EQ's settings are.
    type: "crossover",
    name: "2-Way Crossover",
    category: "filter",
    width: 2,
    height: 2,
    layout: "rows",
    inputs: [audioInput, settingInput("cutoff", "Cutoff")],
    outputs: [
      { id: "low", label: "Low", hint: "audio" },
      { id: "high", label: "High", hint: "audio" },
    ],
    params: [{ id: "cutoff", label: "Cutoff", min: 20, max: 16000, default: 500, curve: "exp", unit: "Hz" }],
    pd: "ge-crossover",
  },
  {
    // Two of them: at Lower into Low and the rest, the rest at Upper into Mid and High. Low
    // also goes through the all-pass Upper's bands add up to, so the three add up to the input.
    type: "crossover-3",
    name: "3-Way Crossover",
    category: "filter",
    width: 2,
    height: 2,
    layout: "rows",
    inputs: [audioInput, settingInput("lower", "Lower"), settingInput("upper", "Upper")],
    outputs: [
      { id: "low", label: "Low", hint: "audio" },
      { id: "mid", label: "Mid", hint: "audio" },
      { id: "high", label: "High", hint: "audio" },
    ],
    params: [
      { id: "lower", label: "Lower", min: 20, max: 16000, default: 250, curve: "exp", unit: "Hz" },
      { id: "upper", label: "Upper", min: 20, max: 16000, default: 2500, curve: "exp", unit: "Hz" },
    ],
    pd: "ge-crossover-3",
  },
  // tanh: rounds the peaks off, more and more squarely as it is driven. Bias shifts the
  // signal first, so one side clips sooner: the even harmonics of a tube stage.
  driven("shaper-soft", "Soft Clip", { label: "Drive", max: 36, default: 6 }, [
    { id: "bias", label: "Bias", min: -1, max: 1, default: 0, curve: "lin" },
  ]),
  driven("shaper-hard", "Hard Clip", { label: "Drive", max: 36, default: 6 }),
  // Reflects what goes past ±1 back inside, with sharp corners (Triangle) or round ones (Sine).
  // Symmetry shifts the signal first, which adds even harmonics.
  driven("shaper-fold", "Wavefolder", { label: "Fold", max: 30, default: 6 }, [
    { id: "symmetry", label: "Symmetry", min: -1, max: 1, default: 0, curve: "lin" },
    choice("shape", "Shape", ["Triangle", "Sine"]),
  ]),
  // Chebyshev polynomial number Order turns a full-level sine into that harmonic; quieter
  // or richer input gives a mix. Order fades between neighbours, and Mod moves it.
  shaper("shaper-cheby", "Chebyshev", [
    { id: "order", label: "Harmonic", short: "Harm", min: 1, max: 8, default: 2, curve: "lin" },
    { id: "mod", label: "Modulation", short: "Mod", min: -7, max: 7, default: 2, curve: "lin" },
    // The input is clipped at ±1 after this gain, as the polynomials run away beyond it.
    { id: "drive", label: "Drive", min: -24, max: 12, default: 0, curve: "lin", unit: "dB" },
  ]),
  // Amount turns the negative half down and then up the other way: 0 leaves the signal
  // alone, 0.5 is half-wave, 1 full-wave (an octave up for a simple wave).
  shaper("shaper-rectify", "Rectifier", [
    { id: "amount", label: "Amount", min: 0, max: 1, default: 1, curve: "lin" },
    { id: "mod", label: "Modulation", short: "Mod", min: -1, max: 1, default: 0.5, curve: "lin" },
  ]),
  // Rate is how many samples a second get through, Bits how finely each is measured.
  shaper("shaper-crush", "Bitcrusher", [
    { id: "rate", label: "Rate", min: 100, max: 18000, default: 6000, curve: "exp", unit: "Hz" },
    // Semitones of Rate per unit of the mod input.
    { id: "mod", label: "Modulation", short: "Mod", min: -96, max: 96, default: 24, curve: "lin", unit: "st" },
    { id: "bits", label: "Bits", min: 1, max: 16, default: 8, curve: "lin" },
  ]),
  // An echo. Each repeat comes back through a low-pass at Tone, times Feedback.
  effect("fx-delay", "Delay", [
    { id: "time", label: "Time", min: 2, max: 2000, default: 300, curve: "exp", unit: "ms" },
    { id: "feedback", label: "Feedback", min: 0, max: 0.95, default: 0.4, curve: "lin" },
    { id: "tone", label: "Tone", min: 200, max: 18000, default: 6000, curve: "exp", unit: "Hz" },
    level("mix", "Mix", 1, 0.35),
  ]),
  reverb,
  // Moves a sound by Shift semitones: two heads read a short line, each sweeping its delay
  // across Window and faded in and out half a cycle apart. A long Window is smoother and
  // smears more. Wholly shifted at its default Mix.
  effect("fx-pitch-shift", "Pitch Shift", [
    { id: "shift", label: "Shift", min: -24, max: 24, default: 12, curve: "lin", unit: "st", step: 1 },
    { id: "window", label: "Window", min: 10, max: 200, default: 80, curve: "exp", unit: "ms" },
    level("mix", "Mix", 1, 1),
  ]),
  // Two taps of a short delay, swept by its own LFO a quarter cycle apart. With Depth low
  // and Feedback up it is a flanger.
  effect(
    "fx-chorus",
    "Chorus",
    [sweepRate(0.6), level("depth", "Depth", 1, 0.5), level("feedback", "Feedback", 0.9, 0), level("mix", "Mix", 1, 0.5)],
    stereoOutputs,
  ),
  // Four all-pass stages swept by its own LFO, mixed with the input: notches that move.
  effect("fx-phaser", "Phaser", [
    sweepRate(0.4),
    level("depth", "Depth", 1, 0.6),
    level("feedback", "Feedback", 0.9, 0.3),
    level("mix", "Mix", 1, 0.5),
  ]),
  // Math: sums, products and the like, on any kind of signal.
  operator("math-add", "Add", "math", [anyInput("a", "A"), anyInput("b", "B")], anyOutput),
  operator("math-subtract", "Subtract", "math", [anyInput("a", "A"), anyInput("b", "B")], anyOutput),
  // A ring modulator for two sounds, a VCA for a sound and a modulation.
  operator("math-multiply", "Multiply", "math", [anyInput("a", "A"), anyInput("b", "B")], anyOutput),
  // Pd's own division: 0 where B is 0, as in Pd 0.49 too. B rests at 0 like any input.
  operator("math-divide", "Divide", "math", [anyInput("a", "A"), anyInput("b", "B")], anyOutput),
  // B times the fraction of A / B: from 0 towards B, with B's sign, and 0 where B is 0.
  operator("math-modulo", "Modulo", "math", [anyInput("a", "A"), anyInput("b", "B")], anyOutput),
  // A value as a signal, to patch into any input: typed in the settings pane, shown on the tile.
  {
    type: "math-constant",
    name: "Constant",
    category: "math",
    width: 1,
    height: 1,
    inputs: [],
    outputs: [anyOutput],
    params: [{ id: "value", label: "Value", min: -10000, max: 10000, default: 1, curve: "lin", entry: true }],
    pd: "ge-math-constant",
  },
  // An attenuverter with an offset: in x Amount + Offset.
  calculator("math-scale", "Scale", "math", [anyInput("in", "In"), settingInput("amount", "Amount"), settingInput("offset", "Offset")], anyOutput, [
    { id: "amount", label: "Amount", min: -2, max: 2, default: 1, curve: "lin" },
    { id: "offset", label: "Offset", min: -1, max: 1, default: 0, curve: "lin" },
  ]),
  // A at Mix 0, B at Mix 1, a straight blend between.
  calculator("math-crossfade", "Crossfade", "math", [anyInput("a", "A"), anyInput("b", "B"), settingInput("mix", "Mix")], anyOutput, [
    level("mix", "Mix", 1, 0.5),
  ]),
  // A lag: follows its input, taking Rise to go up and Fall to come down (95 % of the way).
  calculator("math-smooth", "Smooth", "modulation", [anyInput("in", "In"), settingInput("rise", "Rise"), settingInput("fall", "Fall")], anyOutput, [
    { id: "rise", label: "Rise", min: 0.1, max: 5000, default: 50, curve: "exp", unit: "ms" },
    { id: "fall", label: "Fall", min: 0.1, max: 5000, default: 50, curve: "exp", unit: "ms" },
  ]),
  operator("math-abs", "Abs", "math", [anyInput("in", "In")], anyOutput),
  // To the nearest whole number; a half goes up.
  operator("math-round", "Round", "math", [anyInput("in", "In")], anyOutput),
  operator("math-min", "Min", "math", [anyInput("a", "A"), anyInput("b", "B")], anyOutput),
  operator("math-max", "Max", "math", [anyInput("a", "A"), anyInput("b", "B")], anyOutput),
  // In held between Low and High; where Low is above High it gives High. At its defaults it
  // keeps a signal within 0 to 1, what the inputs of settings take.
  calculator("math-clamp", "Clamp", "math", [anyInput("in", "In"), settingInput("low", "Low"), settingInput("high", "High")], anyOutput, [
    { id: "low", label: "Low", min: -1, max: 1, default: 0, curve: "lin" },
    { id: "high", label: "High", min: -1, max: 1, default: 1, curve: "lin" },
  ]),
  // |In| to the power of Exponent, with In's sign, so that a modulation is curved alike on
  // both sides of 0. Never infinite: what a negative exponent makes of a tiny In stops at
  // e^80, and 0 stays 0.
  calculator("math-power", "Power", "math", [anyInput("in", "In"), settingInput("exponent", "Exponent")], anyOutput, [
    { id: "exponent", label: "Exponent", short: "Exp", min: 0.1, max: 10, default: 1, curve: "exp" },
  ]),
  // The sine of a phase in cycles: one whole cycle from 0 to 1, starting at 0 going up, as
  // from a Clock's Phase or a ramp. A phase outside 0 to 1 wraps.
  operator("math-sin", "Sin", "math", [anyInput("phase", "Phase")], anyOutput),
  // Logic: a signal is on above a half, and what comes out is 0 or 1.
  // On while A is above Threshold. Threshold's input makes it a comparison of two signals.
  calculator("logic-compare", "Compare", "utility", [anyInput("a", "A"), settingInput("threshold", "Threshold")], gateOutput, [
    { id: "threshold", label: "Threshold", min: -1, max: 1, default: 0.5, curve: "lin" },
  ]),
  operator("logic-and", "And", "utility", [gateInput("a", "A"), gateInput("b", "B")], gateOutput),
  operator("logic-or", "Or", "utility", [gateInput("a", "A"), gateInput("b", "B")], gateOutput),
  operator("logic-not", "Not", "utility", [gateInput("in", "In")], gateOutput),
  // Flips each time its input goes on: a latch. The input follows the key gate.
  operator("logic-toggle", "Toggle", "utility", [{ id: "in", label: "In", hint: "gate", precord: "gate" }], gateOutput),
  // Lets through the first of every Divide gates.
  {
    // Lets a cable loop back upstream: what comes in at In goes out of Out a block later (64
    // samples), times Level, without what is near 0 Hz, turned down while what arrives is
    // louder than a ceiling, and held within +-2: a loop over unity holds as a sound instead of
    // running away or sticking to a rail. Two boxes in Pd, so that Pd does not take the loop
    // through it for one.
    type: "feedback",
    name: "Feedback",
    category: "utility",
    width: 2,
    height: 1,
    layout: "rows",
    // The knob is In's own, as the Attenuator's: In times Level.
    inputs: [{ ...audioInput, param: "level" }],
    outputs: [audioOutput],
    params: [level("level", "Level", 1, 0.5)],
    pd: "ge-feedback",
    loopback: "ge-feedback-out",
    place: "outside",
    mono: true,
  },
  calculator("logic-divider", "Divider", "utility", [gateInput("in", "In"), settingInput("divide", "Divide")], gateOutput, [
    { id: "divide", label: "Divide", min: 1, max: 16, default: 2, curve: "lin", step: 1 },
  ]),
  {
    type: "amp",
    name: "Amp",
    category: "level",
    width: 1,
    height: 2,
    layout: "rows",
    // CV is the input of Level: with nothing patched it rests at 1 and the Amp is a volume control.
    inputs: [audioInput, { id: "cv", label: "Level", hint: "mod", param: "level", unpatched: 1 }],
    outputs: [{ id: "out", label: "Out", hint: "audio" }],
    params: [level()],
    pd: "ge-amp",
  },
  {
    // A level set by hand and left there: In times Level, on a tile of one cell. The knob is
    // In's own (an input times its knob, as the Mixer's channels are); there is no CV.
    type: "attenuator",
    name: "Attenuator",
    category: "level",
    width: 1,
    height: 1,
    layout: "rows",
    inputs: [{ ...audioInput, param: "level" }],
    outputs: [audioOutput],
    params: [level("level", "Level", 1, 1)],
    pd: "ge-attenuator",
  },
  {
    type: "mixer",
    name: "Mixer",
    category: "level",
    width: 2,
    height: 1,
    layout: "rows",
    inputs: mixerChannels.map((n) => ({ id: `in${n}`, label: `${n}`, hint: "audio", param: `level${n}` })),
    outputs: [audioOutput],
    params: mixerChannels.map((n) => level(`level${n}`, `Level ${n}`)),
    pd: "ge-mixer",
    growsWithInputs: true,
  },
  {
    // A mono signal placed between left and right at equal power: cos and sin of a quarter
    // turn, so both sides are 0.707 in the middle. Position is the knob times its input, plus
    // Modulation times its amount, held between -1 (left) and 1 (right).
    type: "pan",
    name: "Pan",
    category: "level",
    width: 2,
    height: 2,
    layout: "rows",
    inputs: [audioInput, settingInput("position", "Position"), modInput("mod", "position")],
    outputs: stereoOutputs,
    params: [
      { id: "position", label: "Position", short: "Pos", min: -1, max: 1, default: 0, curve: "lin", decimals: 2 },
      { id: "mod", label: "Modulation", short: "Mod", min: 0, max: 1, default: 1, curve: "lin", decimals: 2 },
    ],
    pd: "ge-pan",
  },
  {
    // Stereo taken apart. Mid is the two mixed, (L + R) / 2, as a stereo signal into an input
    // with one channel is; Side is (L - R) / 2. M/S Join puts them back together exactly.
    type: "stereo-split",
    name: "Split",
    category: "level",
    width: 2,
    height: 2,
    inputs: [stereoInput],
    outputs: [
      { id: "left", label: "Left", hint: "audio" },
      { id: "right", label: "Right", hint: "audio" },
      { id: "mid", label: "Mid", hint: "audio" },
      { id: "side", label: "Side", hint: "audio" },
    ],
    params: [],
    pd: "ge-stereo-split",
  },
  {
    // Two signals as the sides of one stereo signal.
    type: "stereo-join",
    name: "Join",
    category: "level",
    width: 2,
    height: 1,
    inputs: [
      { id: "left", label: "Left", hint: "audio" },
      { id: "right", label: "Right", hint: "audio" },
    ],
    outputs: stereoOutputs,
    params: [],
    pd: "ge-stereo-join",
  },
  {
    // Stereo from a mid and a side: left is M + S, right M - S.
    type: "ms-join",
    name: "M/S Join",
    category: "level",
    width: 2,
    height: 1,
    inputs: [
      { id: "mid", label: "Mid", hint: "audio" },
      { id: "side", label: "Side", hint: "audio" },
    ],
    outputs: stereoOutputs,
    params: [],
    pd: "ge-ms-join",
  },
  {
    // Turns its input down by what the Sidechain's level is over Threshold, less one part in
    // Ratio. With nothing patched there the Sidechain is the input itself, its two sides
    // mixed: one gain turns both down, so a stereo image stays where it is.
    type: "compressor",
    name: "Compressor",
    category: "level",
    width: 2,
    height: 4,
    layout: "rows",
    inputs: [
      stereoInput,
      { id: "side", label: "Sidechain", hint: "audio" },
      settingInput("threshold", "Threshold"),
      settingInput("ratio", "Ratio"),
      settingInput("attack", "Attack"),
      settingInput("release", "Release"),
      settingInput("gain", "Gain"),
    ],
    outputs: stereoOutputs,
    params: [
      { id: "threshold", label: "Threshold", short: "Thresh", min: -60, max: 0, default: -18, curve: "lin", unit: "dB" },
      { id: "ratio", label: "Ratio", min: 1, max: 20, default: 4, curve: "exp" },
      // Both are the time to go 95 % of the way, as a Glide's is.
      { id: "attack", label: "Attack", min: 0.1, max: 200, default: 10, curve: "exp", unit: "ms" },
      { id: "release", label: "Release", min: 10, max: 2000, default: 200, curve: "exp", unit: "ms" },
      { id: "gain", label: "Gain", min: 0, max: 24, default: 0, curve: "lin", unit: "dB" },
    ],
    pd: "ge-compressor",
    normalled: [["in", "side"]],
  },
  {
    // Never lets its output past Ceiling: both sides are turned down together, at once, by
    // what the louder one is over it, and come back up in Release. Gain is before that.
    type: "limiter",
    name: "Limiter",
    category: "level",
    width: 2,
    height: 3,
    layout: "rows",
    inputs: [stereoInput, settingInput("gain", "Gain"), settingInput("ceiling", "Ceiling"), settingInput("release", "Release")],
    outputs: stereoOutputs,
    params: [
      { id: "gain", label: "Gain", min: 0, max: 24, default: 0, curve: "lin", unit: "dB" },
      { id: "ceiling", label: "Ceiling", min: -24, max: 0, default: -1, curve: "lin", unit: "dB" },
      { id: "release", label: "Release", min: 10, max: 2000, default: 150, curve: "exp", unit: "ms" },
    ],
    pd: "ge-limiter",
  },
  {
    // A patch of its own in one tile (`model/block.ts`): this is an empty one. Its ports,
    // knobs and size come from what each holds (`blockDef`).
    type: "block",
    name: "Block",
    category: "utility",
    width: 2,
    height: 1,
    layout: "rows",
    inputs: [],
    outputs: [],
    params: [],
    pd: "",
    block: true,
  },
  {
    // Not a module: a note on the grid. Its size comes from its text (`model/comment.ts`,
    // through `visibleDef`); these are an empty comment's. The patch leaves it out.
    type: "comment",
    name: "Comment",
    category: "utility",
    width: 2,
    height: 1,
    inputs: [],
    outputs: [],
    params: [],
    pd: "",
    comment: true,
  },
];

const BY_TYPE = new Map(DEFS.map((def) => [def.type, def]));

/** Scope modules a patch can show at once: the channels the preview engine has for them. */
export const SCOPE_SLOTS = 8;

/** Every module the editor offers, in palette order. */
export const moduleDefs: readonly ModuleDef[] = DEFS;

export function getModuleDef(type: string): ModuleDef | undefined {
  return BY_TYPE.get(type);
}

/** Abstraction every generated voice uses to turn a note into pitch/gate/velocity signals. */
export const VOICE_ABSTRACTION = "ge-voice";
/**
 * The keyboard as one part: what an input's pre-cord follows outside the voice area, and
 * what Keys gives there. Pitch, gate and velocity, as `ge-voice` gives them in a voice.
 */
export const KEYBOARD_ABSTRACTION = "ge-keyboard";
/**
 * The Aux button for every Aux module, once in `main.pd`: it sends Held and Latched to them,
 * and with argument 1 lights the LED while Latched is on.
 */
export const AUX_BUTTON_ABSTRACTION = "ge-aux-button";
/**
 * The patch's transposition, between `[r notes]` and everything that takes notes, in
 * `main.pd`; its argument is the semitones. Only in a patch that transposes.
 */
export const TRANSPOSE_ABSTRACTION = "ge-transpose";
/** The mono note allocator: one note at a time from the held keys, by priority, legato or not. */
export const MONO_ABSTRACTION = "ge-mono";
/** A unison group's copy's place among the copies, from its number and their count: what the group's shelf gives. */
export const PLACE_ABSTRACTION = "ge-unison-place";

/**
 * The outputs on a container's shelf, the left column of its border. The voice area's give
 * the voice's own signals, as `ge-voice` makes them (in that order); a unison group's give a
 * copy's place among the copies, from -1 (the first) to 1 (the last), and from 0 to 1.
 */
export const VOICE_SHELF: readonly PortDef[] = [
  { id: "pitch", label: "Pitch", hint: "pitch" },
  { id: "gate", label: "Gate", hint: "gate" },
  // The shelf is narrow: its tooltip says Velocity in full.
  { id: "velocity", label: "Vel.", hint: "mod" },
];
export const UNISON_SHELF: readonly PortDef[] = [
  { id: "index", label: "Index", hint: "mod" },
  { id: "uni", label: "0–1", hint: "mod" },
];
