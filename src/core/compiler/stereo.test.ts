import { describe, expect, it } from "vitest";
import { estimateCpu } from "../cost";
import { migrate } from "../model/migrate";
import { parseDocument, serializeDocument } from "../model/serialize";
import * as ops from "../model/ops";
import { DOCUMENT_VERSION, isStereo, type Cable, type ModuleInstance, type PatchDocument } from "../model/types";
import { objectBoxes } from "../pd/inspect";
import { abstractionLibrary } from "../pdlib";
import { compile } from "./index";
import { expandStereo, stereoFlow } from "./stereo";
import { structureKey } from "./structure";

/** A patch with no voice area in the way: x 100 and on is outside the voices. */
const doc = (modules: ModuleInstance[], cables: Cable[], stereo = true): PatchDocument => ({
  version: DOCUMENT_VERSION,
  name: "Test",
  voices: 2,
  voiceArea: { x: -1, y: -1, width: 101, height: 101 },
  modules,
  cables,
  pages: [],
  ...(stereo ? {} : { mono: true }),
});
const m = (id: string, type: string, x: number, y = 0): ModuleInstance => ({ id, type, x, y, params: {} });
const c = (from: string, fromPort: string, to: string, toPort: string): Cable => ({
  from: { module: from, port: fromPort },
  to: { module: to, port: toPort },
});
/** The cables as `from.port>to.port`, with `~` after a half of a mix. */
const wires = (d: PatchDocument) => d.cables.map((w) => `${w.from.module}.${w.from.port}>${w.to.module}.${w.to.port}${w.mix ? "~" : ""}`).sort();
const doubled = (d: PatchDocument) => [...stereoFlow(d).doubled].sort();

const saw = m("ge1", "osc-saw", 0);
const reverb = m("ge2", "fx-reverb", 2);
const filter = m("ge3", "filter-lp", 4);
const out = m("ge4", "audio-out", 100);

describe("stereo where it flows", () => {
  it("doubles nothing that stereo does not reach", () => {
    // Saw, Low-pass, Reverb, Audio Out: the stereo starts at the end.
    const d = doc([saw, filter, reverb, out], [c("ge1", "out", "ge3", "in"), c("ge3", "out", "ge2", "in"), c("ge2", "out", "ge4", "in")]);
    expect(doubled(d)).toEqual([]);
    const built = expandStereo(d);
    expect(built.modules).toHaveLength(4);
    expect(wires(built)).toEqual(["ge1.out>ge3.in", "ge2.out>ge4.in", "ge2.out@R>ge4.in@R", "ge3.out>ge2.in"]);
  });

  it("runs a module that stereo reaches twice, the copy named after it", () => {
    const d = doc([saw, reverb, filter, out], [c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge3", "in"), c("ge3", "out", "ge4", "in")]);
    expect(doubled(d)).toEqual(["ge3"]);
    const built = expandStereo(d);
    expect(built.modules.find((x) => x.id === "ge3r")).toEqual({ ...filter, id: "ge3r", as: "ge3" });
    expect(wires(built)).toEqual(["ge1.out>ge2.in", "ge2.out>ge3.in", "ge2.out@R>ge3r.in", "ge3.out>ge4.in", "ge3r.out>ge4.in@R"]);
    // And on down the chain, through an operator, whose A and B pass a signal on.
    const add = m("ge5", "math-add", 6);
    const longer = doc([saw, reverb, filter, add, out], [c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge3", "in"), c("ge3", "out", "ge5", "a"), c("ge5", "out", "ge4", "in")]);
    expect(doubled(longer)).toEqual(["ge3", "ge5"]);
  });

  it("gives a mono signal into a doubled module to both of it", () => {
    const mixer = m("ge5", "mixer", 4);
    const d = doc([saw, reverb, mixer, out], [c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge5", "in1"), c("ge1", "out", "ge5", "in2"), c("ge5", "out", "ge4", "in")]);
    expect(wires(expandStereo(d))).toEqual(
      expect.arrayContaining(["ge1.out>ge5.in2", "ge1.out>ge5r.in2", "ge2.out>ge5.in1", "ge2.out@R>ge5r.in1"]),
    );
  });

  it("mixes stereo down into an input with one channel", () => {
    // A setting's input: the Low-pass is not doubled, its Cutoff gets both halves.
    const lfo = m("ge5", "fx-chorus", 2, 4);
    const setting = doc([saw, lfo, filter, out], [c("ge1", "out", "ge3", "in"), c("ge5", "out", "ge3", "cutoff"), c("ge3", "out", "ge4", "in")]);
    expect(doubled(setting)).toEqual([]);
    expect(wires(expandStereo(setting))).toEqual(expect.arrayContaining(["ge5.out>ge3.cutoff~", "ge5.out@R>ge3.cutoff~"]));
    // A Scope draws one picture and a Recorder writes one tape: never doubled.
    const scope = m("ge6", "scope", 6);
    const recorder = m("ge7", "sample-recorder", 100, 4);
    const ends = doc([saw, reverb, scope, recorder], [c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge6", "in"), c("ge2", "out", "ge7", "in")]);
    expect(doubled(ends)).toEqual([]);
    expect(wires(expandStereo(ends))).toEqual(
      expect.arrayContaining(["ge2.out>ge6.in~", "ge2.out@R>ge6.in~", "ge2.out>ge7.in~", "ge2.out@R>ge7.in~"]),
    );
  });

  it("never doubles a module that sends notes", () => {
    const arp = m("ge5", "arpeggiator", 100, 8);
    const d = doc([saw, reverb, arp], [c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge5", "clock")]);
    expect(doubled(d)).toEqual([]);
  });

  it("ends on a loop, in a file that has one", () => {
    const mixer = m("ge5", "mixer", 4);
    const d = doc([saw, reverb, mixer, filter], [c("ge2", "out", "ge5", "in1"), c("ge5", "out", "ge3", "in"), c("ge3", "out", "ge5", "in2")]);
    expect(doubled(d)).toEqual(["ge3", "ge5"]);
  });

  it("is all left in a mono patch, and a stereo input gets the one channel on both sides", () => {
    const d = doc([saw, reverb, filter, out], [c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge3", "in"), c("ge3", "out", "ge4", "in")], false);
    expect(doubled(d)).toEqual([]);
    expect(wires(expandStereo(d))).toEqual(["ge1.out>ge2.in", "ge2.out>ge3.in", "ge3.out>ge4.in", "ge3.out>ge4.in@R"]);
    const direct = doc([saw, reverb, out], [c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge4", "in")], false);
    expect(wires(expandStereo(direct))).toEqual(["ge1.out>ge2.in", "ge2.out>ge4.in", "ge2.out>ge4.in@R"]);
  });

  it("normals the Compressor's Sidechain from both sides of In, mixed", () => {
    const compressor = m("ge5", "compressor", 100, 4);
    const d = doc([saw, reverb, compressor, out], [c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge5", "in"), c("ge5", "out", "ge4", "in")]);
    expect(doubled(d)).toEqual([]);
    expect(wires(expandStereo(d))).toEqual(
      expect.arrayContaining(["ge2.out>ge5.in", "ge2.out@R>ge5.in@R", "ge2.out>ge5.side~", "ge2.out@R>ge5.side~"]),
    );
  });
});

describe("compiling stereo", () => {
  const chain = doc([saw, reverb, filter, out], [c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge3", "in"), c("ge3", "out", "ge4", "in")]);

  it("creates the copy under its original's id, and sends the values once", () => {
    const { files, ok } = compile(chain, abstractionLibrary);
    expect(ok).toBe(true);
    const voice = objectBoxes(files["voice.pd"]);
    expect(voice.filter((b) => b.name === "ge-filter-lp").map((b) => b.args)).toEqual([["ge3"], ["ge3"]]);
    // Both copies cross out of the voices: an outlet~ for each side.
    expect(voice.filter((b) => b.name === "outlet~")).toHaveLength(2);
    expect(files["main.pd"].match(/ge3-cutoff/g)).toHaveLength(1);
  });

  it("halves both sides of a mixed-down input in one [*~ 0.5]", () => {
    const scope = m("ge6", "scope", 6);
    const { files } = compile(doc([saw, reverb, scope], [c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge6", "in")]), abstractionLibrary);
    const text = files["voice.pd"];
    const boxes = objectBoxes(text);
    const half = boxes.findIndex((b) => b.name === "*~" && b.args[0] === "0.5");
    const [reverbBox, scopeBox] = [boxes.findIndex((b) => b.name === "ge-fx-reverb"), boxes.findIndex((b) => b.name === "ge-scope")];
    expect(half).toBeGreaterThan(-1);
    for (const wire of [`${reverbBox} 0 ${half} 0`, `${reverbBox} 1 ${half} 0`, `${half} 0 ${scopeBox} 0`]) expect(text).toContain(`#X connect ${wire};`);
  });

  it("reloads when the patch changes between mono and stereo", () => {
    expect(structureKey(ops.setStereo(chain, false))).not.toBe(structureKey(chain));
  });

  it("counts a doubled module twice in the CPU estimate, as one part", () => {
    const mono = estimateCpu(ops.setStereo(chain, false)).parts.find((p) => p.module === "ge3")!;
    const stereo = estimateCpu(chain).parts.filter((p) => p.module === "ge3");
    expect(stereo).toHaveLength(1);
    expect(stereo[0].copies).toBe(2 * mono.copies);
    expect(stereo[0].percent).toBeCloseTo(2 * mono.percent);
  });
});

describe("setting a patch mono or stereo", () => {
  it("is stereo by default, the field's absence, and the same document when nothing changes", () => {
    const stereo = doc([], [], true);
    expect(isStereo(stereo)).toBe(true);
    expect(ops.setStereo(stereo, true)).toBe(stereo);
    const mono = ops.setStereo(stereo, false);
    expect(mono.mono).toBe(true);
    expect(ops.setStereo(mono, false)).toBe(mono);
    expect("mono" in ops.setStereo(mono, true)).toBe(false);
    // And it is saved as it is.
    expect(parseDocument(serializeDocument(mono)).mono).toBe(true);
  });
});

describe("opening a patch from before stereo (version 3)", () => {
  const old = (cables: Cable[]): PatchDocument =>
    ({ ...doc([saw, reverb, out, m("ge5", "limiter", 100, 4)], cables), version: 3 }) as unknown as PatchDocument;

  it("joins a stereo module's two cables into one, in a stereo patch", () => {
    const opened = parseDocument(JSON.stringify(old([c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge4", "left"), c("ge2", "right", "ge4", "right")])));
    expect(opened.version).toBe(DOCUMENT_VERSION);
    expect(isStereo(opened)).toBe(true);
    expect(wires(opened)).toEqual(["ge1.out>ge2.in", "ge2.out>ge4.in"]);
  });

  it("opens one with no cable on a right port as stereo too, the default", () => {
    const opened = migrate(old([c("ge1", "out", "ge4", "left"), c("ge2", "out", "ge5", "in")]));
    expect(isStereo(opened)).toBe(true);
    expect(wires(opened)).toEqual(["ge1.out>ge4.in", "ge2.out>ge5.in"]);
  });

  it("drops the stereo field of an early version 4 file, stereo being the default", () => {
    const early = { ...doc([saw], [], true), stereo: true };
    const opened = parseDocument(JSON.stringify(early));
    expect("stereo" in opened).toBe(false);
    expect(isStereo(opened)).toBe(true);
  });

  it("still refuses one from before the voice area", () => {
    expect(() => parseDocument(JSON.stringify({ ...old([]), version: 2 }))).toThrow(/older version/);
  });
});
