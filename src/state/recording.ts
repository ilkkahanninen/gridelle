import { create } from "zustand";
import { engine, type TakeInfo } from "../bridge/engine";
import * as files from "../bridge/files";
import { presetFileName } from "../core/presets";

/**
 * Recording what the preview plays (the top bar's Record button): a take, recorded before the
 * volume by the engine (`engine/recorder.rs`) and kept there until it is saved, thrown away or
 * replaced by the next. An editor feature: nothing of it is in the patch.
 */
export type RecordingPhase = "idle" | "waiting" | "recording" | "stopping";

interface RecordingState {
  phase: RecordingPhase;
  /** Record waits for a key to go down before the take starts. Remembered between runs. */
  waitForKey: boolean;
  /** How long the take being recorded is so far. */
  seconds: number;
  /** The last take, and where it was last saved. */
  take: { info: TakeInfo; savedAs: string | null } | null;
  /** Why the last recording or save did not work. */
  problem: string | null;
  /** The take's popover is shown. */
  open: boolean;
}

const KEY = "gridelle.recording";

/** How often a recording's length is asked for. */
const POLL_MS = 250;

// Storage is missing in tests and can be refused by the webview: then nothing is remembered.
function rememberedWait(): boolean {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null")?.waitForKey === true;
  } catch {
    return false;
  }
}

export const useRecording = create<RecordingState>(() => ({
  phase: "idle",
  waitForKey: rememberedWait(),
  seconds: 0,
  take: null,
  problem: null,
  open: false,
}));

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A length as minutes and seconds: `0:07`, `12:30`. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The name a take is offered to be saved under: the patch's, and when it was saved. */
export function takeFileName(patchName: string, at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const date = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  return `${presetFileName(patchName)} ${date} ${two(at.getHours())}.${two(at.getMinutes())}.wav`;
}

export function setWaitForKey(waitForKey: boolean): void {
  useRecording.setState({ waitForKey });
  try {
    localStorage.setItem(KEY, JSON.stringify({ waitForKey }));
  } catch {
    // See above.
  }
}

export function showTake(open: boolean): void {
  useRecording.setState({ open });
}

let timer: ReturnType<typeof setInterval> | undefined;
let asking = false;

function stopPolling() {
  if (timer !== undefined) clearInterval(timer);
  timer = undefined;
}

/** Ask how the recording goes: its length, whether a key started it, and whether it stopped by itself. */
async function poll(): Promise<void> {
  if (asking) return;
  asking = true;
  try {
    const status = await engine.recordingStatus();
    const { phase } = useRecording.getState();
    if (phase !== "waiting" && phase !== "recording") return;
    if (status.recording) {
      useRecording.setState({ phase: status.waiting ? "waiting" : "recording", seconds: status.seconds });
    } else {
      // At its limit: the take is there to collect, as at Stop.
      await stopRecording();
    }
  } catch {
    // Asked again in a moment.
  } finally {
    asking = false;
  }
}

/** Start a take, in place of the last one: at once, or at the first key down when the option is on. */
export async function startRecording(): Promise<void> {
  const { phase, waitForKey } = useRecording.getState();
  if (phase !== "idle") return;
  try {
    await engine.startRecording(waitForKey);
  } catch (error) {
    useRecording.setState({ problem: reason(error) });
    return;
  }
  useRecording.setState({ phase: waitForKey ? "waiting" : "recording", seconds: 0, take: null, problem: null, open: false });
  stopPolling();
  timer = setInterval(() => void poll(), POLL_MS);
}

/** Stop the take and show it; one still waiting for a key is no take. */
export async function stopRecording(): Promise<void> {
  const { phase } = useRecording.getState();
  if (phase !== "waiting" && phase !== "recording") return;
  stopPolling();
  useRecording.setState({ phase: "stopping" });
  try {
    const info = await engine.stopRecording();
    useRecording.setState({ phase: "idle", seconds: 0, take: info && { info, savedAs: null }, open: info !== null, problem: null });
  } catch (error) {
    useRecording.setState({ phase: "idle", seconds: 0, take: null, open: false, problem: reason(error) });
  }
}

/** Ask where to save the take, offering a name from `patchName`, and save a copy there. */
export async function saveTake(patchName: string): Promise<void> {
  if (!useRecording.getState().take) return;
  try {
    const path = await files.pickTakePath(takeFileName(patchName, new Date()));
    if (!path) return;
    const savedAs = await engine.saveTake(path);
    useRecording.setState((s) => ({ take: s.take && { ...s.take, savedAs }, problem: null }));
  } catch (error) {
    useRecording.setState({ problem: reason(error) });
  }
}

export async function discardTake(): Promise<void> {
  useRecording.setState({ take: null, open: false, problem: null });
  try {
    await engine.discardTake();
  } catch {
    // Its file is in the preview's temporary folder, which goes when the editor quits.
  }
}
