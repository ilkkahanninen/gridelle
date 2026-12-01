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

/** The audio devices of one kind there are (inputs or outputs), by name, and which is the default. */
export interface DeviceList {
  names: string[];
  default: string | null;
}

/** What the Devices pane shows of a loop: its file's name, its length and its picture. */
export interface LoopInfo {
  name: string;
  seconds: number;
  /** Lowest and highest of each column, left and right mixed. */
  peaks: number[];
}

/** How a recording is going. */
export interface RecordingStatus {
  /** A take is being recorded, or waits for a key: false once it stopped, by itself too (at its limit). */
  recording: boolean;
  /** It waits for a key to go down. */
  waiting: boolean;
  seconds: number;
}

/** A finished take: its length, its picture, whether it stopped at the length limit, and time missing from it. */
export interface TakeInfo {
  seconds: number;
  /** Lowest and highest of each column, left and right mixed. */
  peaks: number[];
  limited: boolean;
  lostMs: number;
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
  /** The audio input devices there are. */
  inputDevices(): Promise<DeviceList>;
  /** The audio output devices there are. */
  outputDevices(): Promise<DeviceList>;
  /**
   * Play the preview through an output device (`null`: the default), at the rate the preview
   * runs at. The answer is a note when the default plays instead (the device not connected,
   * or failing to open), or `null`. Rejects with the reason when it cannot be used, and the
   * one before plays on.
   */
  setOutputDevice(name: string | null): Promise<string | null>;
  /**
   * Make an audio input device the input (`null`: the default), opened while the patch has an
   * Audio In. The answer is why that cannot be (a device not connected), or `null`.
   */
  setInputDevice(name: string | null): Promise<string | null>;
  /**
   * Make a sound file the input, playing over and over from now, whatever the patch. Rejects
   * with the reason when the file cannot be read, and the input stays as it was.
   */
  setInputLoop(path: string): Promise<LoopInfo>;
  /** The loop's level: 1 as recorded. */
  setLoopLevel(level: number): Promise<void>;
  /** Start the loop again from its beginning. */
  restartLoop(): Promise<void>;
  /** How far through the loop the input is, 0 to 1. */
  loopPosition(): Promise<number>;
  /**
   * Start recording a take of what the preview plays, before the volume, in place of the
   * last one. With `waitForKey` it starts at the first key to go down.
   */
  startRecording(waitForKey: boolean): Promise<void>;
  recordingStatus(): Promise<RecordingStatus>;
  /** Stop recording and keep the take, which is the answer; `null` when it was still waiting for a key. */
  stopRecording(): Promise<TakeInfo | null>;
  /** Save a copy of the take at `path` (`.wav` added when missing). Resolves to where it went. */
  saveTake(path: string): Promise<string>;
  discardTake(): Promise<void>;
  /** The MIDI inputs there are, by name. */
  midiInputs(): Promise<string[]>;
  /**
   * Play the patch from the MIDI keyboard by `name` (its notes go to `notes`, as the
   * Organelle's keys' do), or from none. Rejects with the reason it cannot be opened.
   */
  connectMidi(name: string | null): Promise<void>;
  /** Hear of each note the MIDI keyboard plays (a velocity of 0 ends one). Resolves to an unsubscribe function. */
  onMidiNote(handler: (pitch: number, velocity: number) => void): Promise<() => void>;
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
  inputDevices: () => invoke<DeviceList>("engine_input_devices"),
  outputDevices: () => invoke<DeviceList>("engine_output_devices"),
  setOutputDevice: (name) => invoke<string | null>("engine_set_output_device", { name }),
  setInputDevice: (name) => invoke<string | null>("engine_set_input_device", { name }),
  setInputLoop: (path) => invoke<LoopInfo>("engine_set_input_loop", { path }),
  setLoopLevel: (level) => invoke("engine_set_loop_level", { level }),
  restartLoop: () => invoke("engine_restart_loop"),
  loopPosition: () => invoke<number>("engine_loop_position"),
  startRecording: (waitForKey) => invoke("engine_start_recording", { waitForKey }),
  recordingStatus: () => invoke<RecordingStatus>("engine_recording_status"),
  stopRecording: () => invoke<TakeInfo | null>("engine_stop_recording"),
  saveTake: (path) => invoke<string>("engine_save_take", { path }),
  discardTake: () => invoke("engine_discard_take"),
  midiInputs: () => invoke<string[]>("midi_inputs"),
  connectMidi: (name) => invoke("midi_connect", { name }),
  onMidiNote: (handler) => listen<{ pitch: number; velocity: number }>("midi-note", (e) => handler(e.payload.pitch, e.payload.velocity)),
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
  inputDevices: async () => ({ names: [], default: null }),
  outputDevices: async () => ({ names: [], default: null }),
  setOutputDevice: async () => null,
  setInputDevice: async () => null,
  setInputLoop: async () => {
    throw "Playing a sound into the patch needs the desktop app.";
  },
  setLoopLevel: async () => {},
  restartLoop: async () => {},
  loopPosition: async () => 0,
  startRecording: async () => {
    throw "Recording needs the desktop app.";
  },
  recordingStatus: async () => ({ recording: false, waiting: false, seconds: 0 }),
  stopRecording: async () => null,
  saveTake: async () => {
    throw "Recording needs the desktop app.";
  },
  discardTake: async () => {},
  midiInputs: async () => [],
  connectMidi: async () => {},
  onMidiNote: async () => () => {},
  onEvent: async () => () => {},
};

export const engine: PreviewEngine = isTauri() ? desktopEngine : silentEngine;
