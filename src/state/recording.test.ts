import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const status = { recording: true, waiting: false, seconds: 0 };
const take = { seconds: 3.5, peaks: [-0.5, 0.5], limited: false, lostMs: 0 };

vi.mock("../bridge/engine", () => ({
  engine: {
    startRecording: vi.fn(async () => {}),
    recordingStatus: vi.fn(async () => ({ ...status })),
    stopRecording: vi.fn(async () => take),
    saveTake: vi.fn(async (path: string) => path),
    discardTake: vi.fn(async () => {}),
  },
}));
vi.mock("../bridge/files", () => ({
  pickTakePath: vi.fn(async (name: string) => `/takes/${name}`),
}));

import { engine } from "../bridge/engine";
import * as files from "../bridge/files";
import { clock, discardTake, saveTake, setWaitForKey, startRecording, stopRecording, takeFileName, useRecording } from "./recording";

describe("recording the preview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    Object.assign(status, { recording: true, waiting: false, seconds: 0 });
    useRecording.setState({ phase: "idle", waitForKey: false, seconds: 0, take: null, problem: null, open: false });
  });

  afterEach(() => vi.useRealTimers());

  it("names a take after the patch and the time it is saved", () => {
    const at = new Date(2026, 11, 1, 9, 5);
    expect(takeFileName("Basic Synth", at)).toBe("Basic Synth 2026-12-01 09.05.wav");
    expect(takeFileName("a/b: c", at)).toBe("a b c 2026-12-01 09.05.wav");
    expect(takeFileName("", at)).toBe("Untitled 2026-12-01 09.05.wav");
  });

  it("shows a length as minutes and seconds", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(7.9)).toBe("0:07");
    expect(clock(750)).toBe("12:30");
    expect(clock(3600)).toBe("60:00");
  });

  it("records, counts the time, and keeps the take when stopped", async () => {
    await startRecording();
    expect(engine.startRecording).toHaveBeenCalledWith(false);
    expect(useRecording.getState().phase).toBe("recording");
    status.seconds = 1.25;
    await vi.advanceTimersByTimeAsync(300);
    expect(useRecording.getState().seconds).toBe(1.25);
    await stopRecording();
    expect(useRecording.getState()).toMatchObject({ phase: "idle", take: { info: take, savedAs: null }, open: true });
  });

  it("waits for a key when asked to, and a take that never started is none", async () => {
    setWaitForKey(true);
    status.waiting = true;
    await startRecording();
    expect(engine.startRecording).toHaveBeenCalledWith(true);
    expect(useRecording.getState().phase).toBe("waiting");
    status.waiting = false;
    await vi.advanceTimersByTimeAsync(300);
    expect(useRecording.getState().phase).toBe("recording");
    vi.mocked(engine.stopRecording).mockResolvedValueOnce(null);
    await stopRecording();
    expect(useRecording.getState()).toMatchObject({ phase: "idle", take: null, open: false });
  });

  it("collects the take that stopped by itself at its limit", async () => {
    await startRecording();
    status.recording = false;
    await vi.advanceTimersByTimeAsync(300);
    expect(engine.stopRecording).toHaveBeenCalledTimes(1);
    expect(useRecording.getState()).toMatchObject({ phase: "idle", take: { info: take } });
    // And asks no more.
    await vi.advanceTimersByTimeAsync(1000);
    expect(engine.recordingStatus).toHaveBeenCalledTimes(1);
  });

  it("saves the take where the user chose, and throws it away", async () => {
    await startRecording();
    await stopRecording();
    await saveTake("Basic Synth");
    expect(vi.mocked(files.pickTakePath).mock.calls[0][0]).toMatch(/^Basic Synth \d{4}-\d\d-\d\d \d\d\.\d\d\.wav$/);
    expect(useRecording.getState().take?.savedAs).toMatch(/^\/takes\/Basic Synth/);
    // Cancelled: nothing is saved.
    vi.mocked(files.pickTakePath).mockResolvedValueOnce(null);
    await saveTake("Basic Synth");
    expect(engine.saveTake).toHaveBeenCalledTimes(1);
    // A save that fails says why and keeps the take.
    vi.mocked(engine.saveTake).mockRejectedValueOnce("The take could not be saved (disk full).");
    await saveTake("Basic Synth");
    expect(useRecording.getState()).toMatchObject({ problem: "The take could not be saved (disk full).", take: { info: take } });
    await discardTake();
    expect(engine.discardTake).toHaveBeenCalled();
    expect(useRecording.getState()).toMatchObject({ take: null, open: false, problem: null });
  });

  it("says why a take could not start", async () => {
    vi.mocked(engine.startRecording).mockRejectedValueOnce("The take could not be written (no room).");
    await startRecording();
    expect(useRecording.getState()).toMatchObject({ phase: "idle", problem: "The take could not be written (no room)." });
  });
});
