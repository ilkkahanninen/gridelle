import type { SignalHint } from "../modules/types";

/** Bumped whenever the saved document shape changes incompatibly. */
export const DOCUMENT_VERSION = 4;
/**
 * The oldest version a patch file can be and still open: it is brought up to date as it is
 * read (`model/migrate.ts`). Version 3 had a right port of its own on each stereo module.
 */
export const OLDEST_READABLE_VERSION = 3;

/**
 * Module instance id, e.g. `ge12`. It doubles as the prefix of the module's Pd
 * parameter receivers (`ge12-cutoff`), hence the `ge` prefix: it keeps them clear
 * of the names the Organelle host uses itself (`knob1`, `notes`, `vol`, ...).
 */
export type ModuleId = string;

export interface ModuleInstance {
  id: ModuleId;
  /** Key into the module registry, e.g. `osc-saw`. */
  type: string;
  /**
   * A name of the user's own for this module, shown on its tile and wherever its settings
   * are named: the Knob pages panel and the Organelle's screen. Without one the module
   * goes by the name of its type. See `ops.moduleName`.
   */
  name?: string;
  /** Top-left grid cell. */
  x: number;
  y: number;
  /** Parameter values in real units, by parameter id. Missing entries use the default. */
  params: Record<string, number>;
  /**
   * Taken out of the patch as if it were not there (`compiler/bypass.ts`), in the preview and
   * in what is exported: where its first input and first output carry the same kind of
   * signal, what fed the one goes to what the other fed (`ops.passesThrough`); otherwise
   * its outputs give nothing. Absent when it is not bypassed.
   */
  bypassed?: boolean;
  /** A comment's text (`ModuleDef.comment`). Absent when it is empty. */
  text?: string;
  /**
   * The right channel's copy of a module that stereo reaches, named after the module whose
   * receivers it shares. Only in the document the compiler builds from (`compiler/stereo.ts`),
   * never in a saved patch.
   */
  as?: ModuleId;
  /**
   * Pre-cord overrides by input port id. A port with a pre-cord is fed from the
   * voice's pitch/gate/velocity when it has no cable, unless set to `false` here.
   */
  precords?: Record<string, boolean>;
  /** A Block's insides (`ModuleDef.block`): its modules, cables and ports. See `model/block.ts`. */
  block?: BlockContent;
  /**
   * The container the module runs in, said outright rather than by where its tile lies: the
   * container of the Block it was in. Only in the document the compiler builds from
   * (`compiler/blocks.ts`), never in a saved patch.
   */
  container?: string;
  /**
   * The outermost Block a module was in, for naming it in diagnostics and the CPU estimate.
   * Only in the document the compiler builds from (`compiler/blocks.ts`).
   */
  origin?: { id: ModuleId; name: string };
}

/**
 * One of a Block's ports: a row of its tile, and a place on a shelf of its frame inside, the
 * inputs on the left and the outputs on the right. It is made by example (`ops.addBlockPort`):
 * its name and kind are those of the inner port first cabled to it.
 */
export interface BlockPort {
  /** `p<n>`, unique among the Block's inputs and outputs. */
  id: string;
  label: string;
  hint: SignalHint;
  /** A port that carries notes, not a signal. */
  kind?: "notes";
  /**
   * Inputs only: an inner module's setting shown as this row's knob, its value turned from
   * either side. The input beside it is cabled inside to that setting's input.
   */
  knob?: KnobAssignment;
}

/**
 * A Block's insides: a patch of its own, in its own cells and with its own module ids, run
 * where the Block's tile is. Shelf cables name the pseudo-modules `BLOCK_IN` (from an input,
 * `from.module`) and `BLOCK_OUT` (to an output, `to.module`).
 */
export interface BlockContent {
  inputs: BlockPort[];
  outputs: BlockPort[];
  modules: ModuleInstance[];
  cables: Cable[];
  groups?: UnisonGroup[];
  /** The container drawn round the insides when the Block is open: its border holds the shelves. */
  frame: Area;
}

/** The pseudo-module of a Block's inputs, in its shelf cables. */
export const BLOCK_IN = "in";
/** The pseudo-module of a Block's outputs, in its shelf cables. */
export const BLOCK_OUT = "out";

export interface PortRef {
  module: ModuleId;
  port: string;
}

/** A patch cable from an output port to an input port. Every cable is an audio-rate signal. */
export interface Cable {
  from: PortRef;
  to: PortRef;
  /**
   * One half of a stereo signal mixed down into an input with one channel, the other half
   * being a second cable into the same input. Only in the document the compiler builds from
   * (`compiler/stereo.ts`), never in a saved patch.
   */
  mix?: boolean;
}

export interface KnobAssignment {
  module: ModuleId;
  param: string;
  /**
   * What the Organelle's screen calls the setting, when not by the module's name and the
   * setting's: a Block's knob, an inner module's setting, goes by the Block's name and its
   * port's. Only in the document the compiler builds from (`compiler/blocks.ts`).
   */
  label?: { module: string; setting: string };
}

export const KNOBS_PER_PAGE = 4;
export const MAX_PAGES = 8;

export interface KnobPage {
  name: string;
  /** One slot per hardware knob; `null` leaves the knob unused on this page. */
  knobs: (KnobAssignment | null)[];
}

/** Samples a patch can have: the letters A to H in the editor, 0 to 7 in the patch. */
export const SAMPLE_SLOTS = 8;
/** The longest a module's own name may be: what its tile has room for. */
export const MAX_MODULE_NAME = 20;

/** A sample's letter in the editor. */
export const sampleLetter = (slot: number) => String.fromCharCode(65 + slot);
/** The id of the parameter that says which sample a module works on. */
export const SAMPLE_PARAM = "sample";
/** The longest blank tape, in seconds. */
export const MAX_TAPE_SECONDS = 60;

/**
 * A sound the sample modules share. A sound file is referred to where it is on this
 * computer; exporting copies it into the patch folder. A tape starts out silent, for a
 * Recorder to fill. A wavetable is one of the editor's own (`core/wavetables/banks.ts`),
 * for a Wavetable oscillator, which can also read a sound file as one: cut into cycles.
 */
export type SampleSlot =
  | {
      kind: "file";
      /** Where the sound file is. */
      path: string;
      /** Its file name, for showing. */
      name: string;
      /** Its length in samples and its sample rate, as found when it was chosen. */
      frames: number;
      sampleRate: number;
      /**
       * The length of one cycle, in samples, when the file is read as a wavetable. Without
       * it the length is what the file says of itself, or a guess from how long it is.
       */
      cycle?: number;
    }
  | { kind: "tape"; seconds: number }
  | { kind: "wavetable"; bank: string };

/** The longest cycle a sound file can be cut into as a wavetable. */
export const MAX_CYCLE = 8192;

/** A rectangle of grid cells. */
export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Which of the held keys a mono patch plays. */
export type NotePriority = "last" | "low" | "high";
export const NOTE_PRIORITIES: readonly NotePriority[] = ["last", "low", "high"];

/** How the voice area plays notes. */
export interface Voicing {
  /** `poly`: `PatchDocument.voices` notes at once, each on a voice of its own. `mono`: one note at a time. */
  mode: "poly" | "mono";
  /** Mono: which of the held keys sounds. */
  priority: NotePriority;
  /** Mono: a key played while a note sounds changes its pitch without starting it again. */
  legato: boolean;
}

export const DEFAULT_VOICING: Voicing = { mode: "poly", priority: "last", legato: false };

/**
 * A unison group: cells whose modules run `size` times side by side, as many copies, which
 * are added up where a cable leaves the group and each get what a cable brings into it.
 * Like the voice area it has a border of cells, its top row a header. Inside the voice area
 * every voice has its own copies; outside it they run once. A Unison Index in the group
 * gives each copy its place among them.
 */
export interface UnisonGroup {
  /** A module id: groups and modules share them, and a group is selected like a module. */
  id: ModuleId;
  area: Area;
  size: number;
  /**
   * The container the group is in, said outright: that of the Block it was in. Only in the
   * document the compiler builds from (`compiler/blocks.ts`).
   */
  parent?: string;
}

export const MIN_UNISON = 1;
export const MAX_UNISON = 16;
export const DEFAULT_UNISON = 3;

export interface PatchDocument {
  version: typeof DOCUMENT_VERSION;
  name: string;
  /** The notes that play at once, in poly mode. */
  voices: number;
  /** How the voices play notes; `DEFAULT_VOICING` when absent. */
  voicing?: Voicing;
  /** The unison groups, inside the voice area or out of it, never in each other. */
  groups?: UnisonGroup[];
  /**
   * The patch is mono: a stereo output gives its left, and nothing runs twice. Absent, which
   * is the default, the patch is stereo: it carries stereo where it flows, and a module that
   * stereo reaches runs twice, left and right (`compiler/stereo.ts`).
   */
  mono?: boolean;
  /**
   * What is added to every note's pitch where it comes into the patch, before any module
   * gets it: the voices, mono's choice of key, an Arpeggiator, the keyboard outside the
   * voices. None when absent.
   */
  transpose?: Transpose;
  /**
   * The voice area: the modules whose tiles lie inside it run once in every voice, the
   * others once for the whole patch. Its first row is its header. See `model/area.ts`.
   */
  voiceArea: Area;
  modules: ModuleInstance[];
  cables: Cable[];
  pages: KnobPage[];
  /** The patch's samples by slot; `null` or a missing entry is an empty slot. */
  samples?: (SampleSlot | null)[];
  /**
   * Set on the document a Block's insides are edited in (`model/block.ts`): its voice area is
   * the Block's frame, whose left shelf holds these inputs and right shelf these outputs.
   * Never in a saved patch.
   */
  blockView?: {
    inputs: BlockPort[];
    outputs: BlockPort[];
    /** The Block, or one it is in, is in a unison group: no group can be made in it. */
    inGroup?: boolean;
  };
}

export const MIN_VOICES = 1;
export const MAX_VOICES = 16;

/** The patch's transposition, in whole octaves and semitones (`PatchDocument.transpose`). */
export interface Transpose {
  octaves: number;
  semitones: number;
}

/** How far the patch transposes either way: as far as the Transpose module goes. */
export const MAX_TRANSPOSE_OCTAVES = 4;
export const MAX_TRANSPOSE_SEMITONES = 12;

/** No transposition: one object, so that what reads it gets the same thing each time. */
export const NO_TRANSPOSE: Transpose = { octaves: 0, semitones: 0 };
export const transposeOf = (doc: Pick<PatchDocument, "transpose">): Transpose => doc.transpose ?? NO_TRANSPOSE;
/** What the patch adds to every note's pitch, in semitones. */
export const transposition = (doc: Pick<PatchDocument, "transpose">): number => {
  const { octaves, semitones } = transposeOf(doc);
  return octaves * 12 + semitones;
};

/** Whether a patch carries stereo where it flows: unless it says it is mono. */
export const isStereo = (doc: Pick<PatchDocument, "mono">): boolean => !doc.mono;

export const voicingOf = (doc: Pick<PatchDocument, "voicing">): Voicing => doc.voicing ?? DEFAULT_VOICING;
/** How many notes sound at once, which is how many voices run. */
export const notesAtOnce = (doc: Pick<PatchDocument, "voices" | "voicing">): number =>
  voicingOf(doc).mode === "mono" ? 1 : doc.voices;

export function emptyDocument(name = "Untitled"): PatchDocument {
  return { version: DOCUMENT_VERSION, name, voices: 4, voiceArea: { x: 0, y: 0, width: 0, height: 0 }, modules: [], cables: [], pages: [] };
}
