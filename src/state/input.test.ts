import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../bridge/engine", () => ({
  engine: {
    inputDevices: vi.fn(async () => ({ names: ["Built-in", "Interface"], default: "Built-in" })),
    setInputDevice: vi.fn(async () => null),
    setInputLoop: vi.fn(async (path: string) => ({ name: path.split("/").pop(), seconds: 2, peaks: [] })),
    setLoopLevel: vi.fn(async () => {}),
    restartLoop: vi.fn(async () => {}),
    loopPosition: vi.fn(async () => 0),
  },
}));

import { engine } from "../bridge/engine";
import { hearsInput, parseRemembered, playLoop, startInput, useInput } from "./input";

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

describe("the preview's input", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("localStorage", storage());
    useInput.setState({ kind: "device", device: null, loop: null, level: 1, deviceProblem: null, loopProblem: null, loading: false });
  });

  it("reads back what it remembered, and the default device from anything else", () => {
    expect(parseRemembered(JSON.stringify({ kind: "loop", device: "Interface", loop: "/a/loop.wav", level: 0.5 }))).toEqual({
      kind: "loop",
      device: "Interface",
      loop: "/a/loop.wav",
      level: 0.5,
    });
    const nothing = { kind: "device", device: null, loop: null, level: 1 };
    expect(parseRemembered(null)).toEqual(nothing);
    expect(parseRemembered("not json")).toEqual(nothing);
    // A loop with no file is the device; a level out of range is kept to it.
    expect(parseRemembered(JSON.stringify({ kind: "loop", level: 9 }))).toEqual({ ...nothing, level: 2 });
  });

  it("plays the remembered loop again when the editor starts", async () => {
    await playLoop("/sounds/guitar.wav");
    useInput.setState({ kind: "device", loop: null });
    await startInput();
    expect(engine.setInputLoop).toHaveBeenLastCalledWith("/sounds/guitar.wav");
    expect(useInput.getState()).toMatchObject({ kind: "loop", loop: { path: "/sounds/guitar.wav" }, devices: ["Built-in", "Interface"] });
  });

  it("plays the device when the remembered loop cannot be read, and says why", async () => {
    localStorage.setItem("gridelle.input", JSON.stringify({ kind: "loop", device: "Interface", loop: "/gone.wav", level: 1.5 }));
    vi.mocked(engine.setInputLoop).mockRejectedValueOnce("gone.wav is not where the patch expects it: /gone.wav");
    await startInput();
    expect(engine.setLoopLevel).toHaveBeenCalledWith(1.5);
    expect(engine.setInputDevice).toHaveBeenLastCalledWith("Interface");
    expect(useInput.getState()).toMatchObject({ kind: "device", device: "Interface", loopProblem: "gone.wav is not where the patch expects it: /gone.wav" });
  });

  it("is heard where the patch has an Audio In that plays, in a Block too", () => {
    const module = (type: string, more = {}) => ({ id: "ge1", type, x: 0, y: 0, params: {}, ...more });
    expect(hearsInput([module("osc-saw")])).toBe(false);
    expect(hearsInput([module("audio-in")])).toBe(true);
    expect(hearsInput([module("audio-in", { bypassed: true })])).toBe(false);
    const block = { inputs: [], outputs: [], modules: [module("audio-in")], cables: [], frame: { x: 0, y: 0, width: 4, height: 4 } };
    expect(hearsInput([module("block", { block })])).toBe(true);
  });
});
