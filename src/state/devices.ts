import { create } from "zustand";
import { engine, type LoopInfo } from "../bridge/engine";
import * as files from "../bridge/files";

/**
 * The preview's devices (the Devices pane): the audio output it plays through; what plays into
 * the patch's Audio In, an audio input device or a sound file over and over, to hear what a
 * patch does to an instrument; and the MIDI keyboard whose notes play it. Editor settings: not
 * in the patch, not exported, remembered between runs.
 */
interface DevicesState {
  /** The output device chosen, by name; `null` for the default. */
  output: string | null;
  outputs: string[];
  defaultOutput: string | null;
  /** What became of the output chosen: the default playing instead, or why it cannot be used. */
  outputProblem: string | null;
  /** Which of the two plays. */
  kind: "device" | "loop";
  /** The device chosen, by name; `null` for the default. */
  device: string | null;
  /** The loop last loaded, kept while the device plays so that it can be played again. */
  loop: { path: string; info: LoopInfo } | null;
  /** The loop's level: 1 as recorded. */
  level: number;
  devices: string[];
  defaultDevice: string | null;
  /** Why the device chosen is not what plays (one not connected, or none at all). */
  deviceProblem: string | null;
  /** Why the sound last asked for could not be played. */
  loopProblem: string | null;
  /** A sound is being read. */
  loading: boolean;
  /** The MIDI keyboard chosen, by name; `null` for none. */
  midi: string | null;
  midiInputs: string[];
  /** Why the MIDI keyboard chosen does not play. */
  midiProblem: string | null;
  /** The last note it played, and whether it is still held: to see that it is heard. */
  midiNote: { pitch: number; held: boolean } | null;
}

export const useDevices = create<DevicesState>(() => ({
  output: null,
  outputs: [],
  defaultOutput: null,
  outputProblem: null,
  kind: "device",
  device: null,
  loop: null,
  level: 1,
  devices: [],
  defaultDevice: null,
  deviceProblem: null,
  loopProblem: null,
  loading: false,
  midi: null,
  midiInputs: [],
  midiProblem: null,
  midiNote: null,
}));

/** What is remembered between runs: the output's name; which input plays, the device's name, the loop's file and its level; the MIDI keyboard's name. */
export interface RememberedInput {
  output: string | null;
  kind: "device" | "loop";
  device: string | null;
  loop: string | null;
  level: number;
  midi: string | null;
}

const KEY = "gridelle.input";
const NOTHING: RememberedInput = { output: null, kind: "device", device: null, loop: null, level: 1, midi: null };

/** What `text` remembers, as much of it as makes sense; the default device otherwise. */
export function parseRemembered(text: string | null): RememberedInput {
  try {
    const data = JSON.parse(text ?? "null");
    if (typeof data !== "object" || data === null) return NOTHING;
    const named = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
    const loop = named(data.loop);
    const level = typeof data.level === "number" && Number.isFinite(data.level) ? Math.min(2, Math.max(0, data.level)) : 1;
    return { output: named(data.output), kind: data.kind === "loop" && loop ? "loop" : "device", device: named(data.device), loop, level, midi: named(data.midi) };
  } catch {
    return NOTHING;
  }
}

// Storage is missing in tests and can be refused by the webview: then nothing is remembered.
function remember() {
  const { output, kind, device, loop, level, midi } = useDevices.getState();
  try {
    localStorage.setItem(KEY, JSON.stringify({ output, kind, device, loop: loop?.path ?? null, level, midi }));
  } catch {
    // See above.
  }
}

function remembered(): RememberedInput {
  try {
    return parseRemembered(localStorage.getItem(KEY));
  } catch {
    return NOTHING;
  }
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Ask what audio devices and MIDI inputs there are, for the pane's lists. */
export async function refreshDevices(): Promise<void> {
  try {
    const { names, default: defaultDevice } = await engine.inputDevices();
    const { names: outputs, default: defaultOutput } = await engine.outputDevices();
    useDevices.setState({ devices: names, defaultDevice, outputs, defaultOutput });
  } catch {
    // No engine: no devices to list.
  }
  try {
    useDevices.setState({ midiInputs: await engine.midiInputs() });
  } catch {
    // No MIDI on this computer: none to list.
  }
}

/**
 * Play the preview through the output device `name` (`null`: the default). One that cannot
 * be used leaves the one before chosen, and says why.
 */
export async function chooseOutput(name: string | null): Promise<void> {
  const before = useDevices.getState().output;
  useDevices.setState({ output: name, outputProblem: null });
  try {
    useDevices.setState({ outputProblem: await engine.setOutputDevice(name) });
  } catch (error) {
    useDevices.setState({ output: before, outputProblem: reason(error) });
  }
  remember();
}

/** Play the patch from the MIDI keyboard `name`, or from none. */
export async function chooseMidi(name: string | null): Promise<void> {
  useDevices.setState({ midi: name, midiProblem: null, midiNote: null });
  remember();
  try {
    await engine.connectMidi(name);
  } catch (error) {
    useDevices.setState({ midiProblem: reason(error) });
  }
}

let listening = false;

/** Hear of the MIDI keyboard's notes, once, to show the last of them in the pane. */
async function listenToMidi(): Promise<void> {
  if (listening) return;
  listening = true;
  await engine.onMidiNote((pitch, velocity) => useDevices.setState({ midiNote: { pitch, held: velocity > 0 } }));
}

/** Make the device `name` (`null`: the default) the input. */
export async function chooseDevice(name: string | null): Promise<void> {
  useDevices.setState({ kind: "device", device: name, deviceProblem: null });
  remember();
  try {
    useDevices.setState({ deviceProblem: await engine.setInputDevice(name) });
  } catch (error) {
    useDevices.setState({ deviceProblem: reason(error) });
  }
}

/** Play the sound file at `path` into the patch, over and over from its start. */
export async function playLoop(path: string): Promise<boolean> {
  useDevices.setState({ loading: true, loopProblem: null });
  try {
    const info = await engine.setInputLoop(path);
    useDevices.setState({ kind: "loop", loop: { path, info }, loading: false });
    remember();
    return true;
  } catch (error) {
    useDevices.setState({ loading: false, loopProblem: reason(error) });
    return false;
  }
}

/** Choose a sound file and play it into the patch at once. */
export async function loadLoop(): Promise<void> {
  const path = await files.pickSoundFile();
  if (path) await playLoop(path);
}

export function setLoopLevel(level: number): void {
  useDevices.setState({ level });
  remember();
  void engine.setLoopLevel(level);
}

export function restartLoop(): void {
  void engine.restartLoop();
}

/**
 * Put back what was remembered, once, when the editor starts: the loop, playing, or the
 * device. A loop whose file cannot be read any more leaves the device playing, and says why.
 */
export async function startDevices(): Promise<void> {
  const saved = remembered();
  useDevices.setState({ device: saved.device, level: saved.level });
  await refreshDevices();
  if (saved.output) await chooseOutput(saved.output);
  await listenToMidi();
  // A MIDI keyboard not connected now says so; choosing it again once it is plays it.
  if (saved.midi) await chooseMidi(saved.midi);
  try {
    await engine.setLoopLevel(saved.level);
  } catch {
    // No engine: nothing plays anyway.
  }
  // A loop that cannot be read any more says why in its place, and the device plays.
  if (saved.kind === "loop" && saved.loop && (await playLoop(saved.loop))) return;
  await chooseDevice(saved.device);
}
