import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { SampleFile } from "../core/compiler";

/** A Pd atom: a number or a symbol. */
export type Atom = number | string;

/** Something the running patch printed, or sent to a host name (screen lines, LED). */
export type PdEvent =
  | { kind: "print"; text: string }
  | { kind: "message"; recv: string; atoms: Atom[] };

export interface EngineStatus {
  running: boolean;
  error: string | null;
  sampleRate: number | null;
}

/** Patch files by name, e.g. `{ "main.pd": "#N canvas ..." }`. */
export type PatchFiles = Record<string, string>;

/** A file of sound a patch plays: the name it has in the patch folder, and what it is made from. */
export type SoundFile = SampleFile;

/**
 * The live preview. The editor talks to Pd only through this interface, so the
 * native libpd backend could be swapped for another runtime without touching the UI.
 */
export interface PreviewEngine {
  status(): Promise<EngineStatus>;
  /**
   * Replace the running patch. `entry` is the main patch's file name, and `sounds` the
   * sound files it plays, which are converted and put beside it; one that cannot be read
   * rejects the load, and the old patch plays on. A patch with an Audio In module is fed
   * the computer's audio input; when that cannot be opened the patch plays without it,
   * and the answer is the reason. Otherwise `null`.
   */
  load(files: PatchFiles, entry: string, sounds: SoundFile[]): Promise<string | null>;
  /** Send to a receiver in the patch: a hardware name (`knob1`, `notes`) or a parameter. */
  send(recv: string, ...atoms: Atom[]): Promise<void>;
  setVolume(volume: number): Promise<void>;
  /**
   * The highest level of the input's left and right and the output's left and right since
   * this was last asked (the output after the volume): what the Organelle's meters show.
   */
  levels(): Promise<[number, number, number, number]>;
  /**
   * What a Scope module shows. `slot` is the scope's number less one; the answer is, for
   * each of its two inputs, the last `length` samples it tapped as `columns` pairs of lowest
   * and highest, left to right (fewer while there is less to show), the two over the same
   * stretch. With `trigger` the window starts where the first input last rose through its
   * middle (the second's, when the first is flat), so a steady wave stands still.
   */
  scope(slot: number, length: number, columns: number, trigger: boolean): Promise<number[][]>;
  /** Subscribe to patch output. Resolves to an unsubscribe function. */
  onEvent(handler: (event: PdEvent) => void): Promise<() => void>;
}

const desktopEngine: PreviewEngine = {
  status: () => invoke<EngineStatus>("engine_status"),
  load: (files, entry, sounds) => invoke<string | null>("engine_load", { files, entry, samples: sounds }),
  send: (recv, ...atoms) => invoke("engine_send", { recv, atoms }),
  setVolume: (volume) => invoke("engine_set_volume", { volume }),
  levels: () => invoke<[number, number, number, number]>("engine_levels"),
  scope: (slot, length, columns, trigger) => invoke<number[][]>("engine_scope", { slot, length, columns, trigger }),
  onEvent: (handler) => listen<PdEvent>("pd-event", (e) => handler(e.payload)),
};

/** Stand-in when the UI runs in a plain browser (UI development): editing works, nothing sounds. */
const silentEngine: PreviewEngine = {
  status: async () => ({ running: false, error: "The audio preview needs the desktop app.", sampleRate: null }),
  load: async () => null,
  send: async () => {},
  setVolume: async () => {},
  levels: async () => [0, 0, 0, 0],
  scope: async () => [],
  onEvent: async () => () => {},
};

export const engine: PreviewEngine = isTauri() ? desktopEngine : silentEngine;
