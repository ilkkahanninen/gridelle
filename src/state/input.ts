import { create } from "zustand";
import { engine, type LoopInfo } from "../bridge/engine";
import * as files from "../bridge/files";
import type { ModuleInstance } from "../core/model/types";

/**
 * What plays into the patch's Audio In in the preview (the Input pane): an audio input
 * device, or a sound file over and over, to hear what a patch does to an instrument. An
 * editor setting: not in the patch, not exported, remembered between runs.
 */
interface InputState {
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
}

export const useInput = create<InputState>(() => ({
  kind: "device",
  device: null,
  loop: null,
  level: 1,
  devices: [],
  defaultDevice: null,
  deviceProblem: null,
  loopProblem: null,
  loading: false,
}));

/** What is remembered between runs: which plays, the device's name, the loop's file and its level. */
export interface RememberedInput {
  kind: "device" | "loop";
  device: string | null;
  loop: string | null;
  level: number;
}

const KEY = "gridelle.input";
const NOTHING: RememberedInput = { kind: "device", device: null, loop: null, level: 1 };

/** What `text` remembers, as much of it as makes sense; the default device otherwise. */
export function parseRemembered(text: string | null): RememberedInput {
  try {
    const data = JSON.parse(text ?? "null");
    if (typeof data !== "object" || data === null) return NOTHING;
    const named = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
    const loop = named(data.loop);
    const level = typeof data.level === "number" && Number.isFinite(data.level) ? Math.min(2, Math.max(0, data.level)) : 1;
    return { kind: data.kind === "loop" && loop ? "loop" : "device", device: named(data.device), loop, level };
  } catch {
    return NOTHING;
  }
}

// Storage is missing in tests and can be refused by the webview: then nothing is remembered.
function remember() {
  const { kind, device, loop, level } = useInput.getState();
  try {
    localStorage.setItem(KEY, JSON.stringify({ kind, device, loop: loop?.path ?? null, level }));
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

/** Ask the engine what devices there are, for the pane's list. */
export async function refreshDevices(): Promise<void> {
  try {
    const { names, default: defaultDevice } = await engine.inputDevices();
    useInput.setState({ devices: names, defaultDevice });
  } catch {
    // No engine: no devices to list.
  }
}

/** Make the device `name` (`null`: the default) the input. */
export async function chooseDevice(name: string | null): Promise<void> {
  useInput.setState({ kind: "device", device: name, deviceProblem: null });
  remember();
  try {
    useInput.setState({ deviceProblem: await engine.setInputDevice(name) });
  } catch (error) {
    useInput.setState({ deviceProblem: reason(error) });
  }
}

/** Play the sound file at `path` into the patch, over and over from its start. */
export async function playLoop(path: string): Promise<boolean> {
  useInput.setState({ loading: true, loopProblem: null });
  try {
    const info = await engine.setInputLoop(path);
    useInput.setState({ kind: "loop", loop: { path, info }, loading: false });
    remember();
    return true;
  } catch (error) {
    useInput.setState({ loading: false, loopProblem: reason(error) });
    return false;
  }
}

/** Choose a sound file and play it into the patch at once. */
export async function loadLoop(): Promise<void> {
  const path = await files.pickSoundFile();
  if (path) await playLoop(path);
}

export function setLoopLevel(level: number): void {
  useInput.setState({ level });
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
export async function startInput(): Promise<void> {
  const saved = remembered();
  useInput.setState({ device: saved.device, level: saved.level });
  await refreshDevices();
  try {
    await engine.setLoopLevel(saved.level);
  } catch {
    // No engine: nothing plays anyway.
  }
  // A loop that cannot be read any more says why in its place, and the device plays.
  if (saved.kind === "loop" && saved.loop && (await playLoop(saved.loop))) return;
  await chooseDevice(saved.device);
}

/** Whether the patch has an Audio In that plays, a Block's inside included: what hears the input. */
export function hearsInput(modules: readonly ModuleInstance[]): boolean {
  return modules.some((m) => !m.bypassed && (m.type === "audio-in" || (!!m.block && hearsInput(m.block.modules))));
}
