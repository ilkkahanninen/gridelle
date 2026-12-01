import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../bridge/engine", () => ({
  engine: {
    inputDevices: vi.fn(async () => ({ names: ["Built-in", "Interface"], default: "Built-in" })),
    outputDevices: vi.fn(async () => ({ names: ["Speakers", "Interface"], default: "Speakers" })),
    setOutputDevice: vi.fn(async () => null),
    setInputDevice: vi.fn(async () => null),
    setInputLoop: vi.fn(async (path: string) => ({ name: path.split("/").pop(), seconds: 2, peaks: [] })),
    setLoopLevel: vi.fn(async () => {}),
    restartLoop: vi.fn(async () => {}),
    loopPosition: vi.fn(async () => 0),
    midiInputs: vi.fn(async () => ["Keystation 49"]),
    connectMidi: vi.fn(async () => {}),
    onMidiNote: vi.fn(async () => () => {}),
  },
}));

import { engine } from "../bridge/engine";
import { chooseMidi, chooseOutput, parseRemembered, playLoop, startDevices, useDevices } from "./devices";

/** A stand-in for the webview's storage. */
function storage(): Storage {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
    clear: () => items.clear(),
    key: () => null,
    get length() {
      return items.size;
    },
  };
}

describe("the preview's devices", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("localStorage", storage());
    useDevices.setState({ output: null, outputProblem: null, kind: "device", device: null, loop: null, level: 1, deviceProblem: null, loopProblem: null, loading: false, midi: null, midiProblem: null });
  });

  it("reads back what it remembered, and the default device from anything else", () => {
    expect(parseRemembered(JSON.stringify({ output: "Interface", kind: "loop", device: "Interface", loop: "/a/loop.wav", level: 0.5, midi: "Keystation 49" }))).toEqual({
      output: "Interface",
      kind: "loop",
      device: "Interface",
      loop: "/a/loop.wav",
      level: 0.5,
      midi: "Keystation 49",
    });
    const nothing = { output: null, kind: "device", device: null, loop: null, level: 1, midi: null };
    expect(parseRemembered(null)).toEqual(nothing);
    expect(parseRemembered("not json")).toEqual(nothing);
    // A loop with no file is the device; a level out of range is kept to it.
    expect(parseRemembered(JSON.stringify({ kind: "loop", level: 9 }))).toEqual({ ...nothing, level: 2 });
  });

  it("plays the remembered loop again when the editor starts", async () => {
    await playLoop("/sounds/guitar.wav");
    useDevices.setState({ kind: "device", loop: null });
    await startDevices();
    expect(engine.setInputLoop).toHaveBeenLastCalledWith("/sounds/guitar.wav");
    expect(useDevices.getState()).toMatchObject({ kind: "loop", loop: { path: "/sounds/guitar.wav" }, devices: ["Built-in", "Interface"] });
  });

  it("plays the device when the remembered loop cannot be read, and says why", async () => {
    localStorage.setItem("gridelle.input", JSON.stringify({ kind: "loop", device: "Interface", loop: "/gone.wav", level: 1.5 }));
    vi.mocked(engine.setInputLoop).mockRejectedValueOnce("gone.wav is not where the patch expects it: /gone.wav");
    await startDevices();
    expect(engine.setLoopLevel).toHaveBeenCalledWith(1.5);
    expect(engine.setInputDevice).toHaveBeenLastCalledWith("Interface");
    expect(useDevices.getState()).toMatchObject({ kind: "device", device: "Interface", loopProblem: "gone.wav is not where the patch expects it: /gone.wav" });
  });

  it("plays from the remembered MIDI keyboard again, and says why one cannot be opened", async () => {
    localStorage.setItem("gridelle.input", JSON.stringify({ kind: "device", midi: "Keystation 49" }));
    await startDevices();
    expect(engine.connectMidi).toHaveBeenLastCalledWith("Keystation 49");
    expect(useDevices.getState()).toMatchObject({ midi: "Keystation 49", midiInputs: ["Keystation 49"], midiProblem: null });

    vi.mocked(engine.connectMidi).mockRejectedValueOnce("Keystation 49 is not connected.");
    await startDevices();
    expect(useDevices.getState()).toMatchObject({ midi: "Keystation 49", midiProblem: "Keystation 49 is not connected." });
    // Choosing none lets it go, and is remembered.
    await chooseMidi(null);
    expect(engine.connectMidi).toHaveBeenLastCalledWith(null);
    expect(JSON.parse(localStorage.getItem("gridelle.input")!).midi).toBeNull();
  });

  it("plays through the remembered output, and keeps the one before when another cannot be used", async () => {
    localStorage.setItem("gridelle.input", JSON.stringify({ output: "Interface" }));
    await startDevices();
    expect(engine.setOutputDevice).toHaveBeenLastCalledWith("Interface");
    expect(useDevices.getState()).toMatchObject({ output: "Interface", outputs: ["Speakers", "Interface"], defaultOutput: "Speakers", outputProblem: null });

    vi.mocked(engine.setOutputDevice).mockRejectedValueOnce("Speakers cannot be used: it does not run at 44.1 kHz, the rate of the preview.");
    await chooseOutput("Speakers");
    expect(useDevices.getState()).toMatchObject({ output: "Interface", outputProblem: "Speakers cannot be used: it does not run at 44.1 kHz, the rate of the preview." });
    expect(JSON.parse(localStorage.getItem("gridelle.input")!).output).toBe("Interface");
  });
});
