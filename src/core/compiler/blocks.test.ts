import { describe, expect, it } from "vitest";
import { estimateCpu } from "../cost";
import * as ops from "../model/ops";
import { BLOCK_IN, BLOCK_OUT, DOCUMENT_VERSION, type BlockContent, type Cable, type ModuleInstance, type PatchDocument } from "../model/types";
import { objectBoxes } from "../pd/inspect";
import { abstractionLibrary } from "../pdlib";
import { analyze } from "./analyze";
import { builtDocument } from "./built";
import { compile } from "./index";
import { structureKey } from "./structure";
import { basicSynth } from "../fixtures";
import { makeBlock } from "../model/block";

const c = (from: string, fromPort: string, to: string, toPort: string): Cable => ({ from: { module: from, port: fromPort }, to: { module: to, port: toPort } });
const wires = (cables: Cable[]) => cables.map((w) => `${w.from.module}.${w.from.port}>${w.to.module}.${w.to.port}`).sort();
const m = (id: string, type: string, x: number, y = 0, params: Record<string, number> = {}): ModuleInstance => ({ id, type, x, y, params });
const frame = { x: 0, y: 0, width: 12, height: 8 };

/** In → Low-pass → Soft Clip → Out, with the Low-pass's Cutoff on the Block as a knob. */
const fat = (): BlockContent => ({
  inputs: [
    { id: "p1", label: "In", hint: "audio" },
    { id: "p2", label: "Cutoff", hint: "mod", knob: { module: "ge1", param: "cutoff" } },
  ],
  outputs: [{ id: "p3", label: "Out", hint: "audio" }],
  modules: [m("ge1", "filter-lp", 1, 1, { cutoff: 800 }), m("ge2", "shaper-soft", 4, 1)],
  cables: [c(BLOCK_IN, "p1", "ge1", "in"), c(BLOCK_IN, "p2", "ge1", "cutoff"), c("ge1", "out", "ge2", "in"), c("ge2", "out", BLOCK_OUT, "p3")],
  frame,
});

/** Inside the voice area: x and y from -1 to 38. Audio Out at x 50 is outside. */
const doc = (modules: ModuleInstance[], cables: Cable[], extra: Partial<PatchDocument> = {}): PatchDocument => ({
  version: DOCUMENT_VERSION,
  name: "Test",
  voices: 2,
  voiceArea: { x: -1, y: -1, width: 40, height: 40 },
  modules,
  cables,
  pages: [],
  ...extra,
});
const block = (id: string, content: BlockContent, x: number, y = 0, name = "Fat Filter"): ModuleInstance => ({ id, type: "block", name, x, y, params: {}, block: content });
const saw = m("ge1", "osc-saw", 0);
const out = m("ge3", "audio-out", 50);
const chain = (content = fat(), extra: Partial<PatchDocument> = {}) =>
  doc([saw, block("ge2", content, 3), out], [c("ge1", "out", "ge2", "p1"), c("ge2", "p3", "ge3", "in")], extra);

describe("flattening Blocks", () => {
  it("puts what a Block holds in its place, cabled through its ports", () => {
    const built = builtDocument(chain());
    expect(built.modules.map((x) => x.id).sort()).toEqual(["ge1", "ge2z1", "ge2z2", "ge3"]);
    expect(wires(built.cables)).toEqual(expect.arrayContaining(["ge1.out>ge2z1.in", "ge2z1.out>ge2z2.in", "ge2z2.out>ge3.in", "ge2z2.out>ge3.in@R"]));
    const inner = built.modules.find((x) => x.id === "ge2z1")!;
    expect(inner).toMatchObject({ container: "voice", name: "Fat Filter: Low-pass", origin: { id: "ge2", name: "Fat Filter" }, params: { cutoff: 800 } });
    const result = compile(chain(), abstractionLibrary);
    expect(result.diagnostics).toEqual([]);
    const voice = objectBoxes(result.files["voice.pd"]);
    expect(voice.filter((b) => b.name === "ge-filter-lp").map((b) => b.args)).toEqual([["ge2z1"]]);
    // Its knob's value is the inner setting's, sent to the inner receiver.
    expect(result.params).toEqual(expect.arrayContaining([expect.objectContaining({ receiver: "ge2z1-cutoff", value: 800 })]));
  });

  it("leaves what an unpatched input is cabled to unpatched, so it follows the voice as it would", () => {
    const content: BlockContent = {
      inputs: [{ id: "p1", label: "Pitch", hint: "pitch" }],
      outputs: [{ id: "p2", label: "Out", hint: "audio" }],
      modules: [m("ge1", "osc-sine", 1, 1)],
      cables: [c(BLOCK_IN, "p1", "ge1", "pitch"), c("ge1", "out", BLOCK_OUT, "p2")],
      frame,
    };
    const patch = doc([block("ge2", content, 3), out], [c("ge2", "p2", "ge3", "in")]);
    const analysis = analyze(patch);
    expect(analysis.diagnostics).toEqual([]);
    expect(analysis.precords).toEqual(expect.arrayContaining([expect.objectContaining({ signal: "pitch", to: "ge2z1" })]));
    // Patched, the cable from outside is what it gets.
    const patched = analyze({ ...patch, modules: [saw, ...patch.modules], cables: [...patch.cables, c("ge1", "out", "ge2", "p1")] });
    expect(patched.precords.some((p) => p.to === "ge2z1" && p.signal === "pitch")).toBe(false);
  });

  it("sends an input to all it is cabled to inside, and straight on to an output", () => {
    const content: BlockContent = {
      inputs: [{ id: "p1", label: "In", hint: "audio" }],
      outputs: [
        { id: "p2", label: "Low", hint: "audio" },
        { id: "p3", label: "Dry", hint: "audio" },
      ],
      modules: [m("ge1", "filter-lp", 1, 1), m("ge2", "filter-hp", 4, 1)],
      cables: [c(BLOCK_IN, "p1", "ge1", "in"), c(BLOCK_IN, "p1", "ge2", "in"), c("ge1", "out", BLOCK_OUT, "p2"), c(BLOCK_IN, "p1", BLOCK_OUT, "p3")],
      frame,
    };
    const mixer = m("ge4", "mixer", 50, 4);
    const built = builtDocument(doc([saw, block("ge2", content, 3), mixer, out], [c("ge1", "out", "ge2", "p1"), c("ge2", "p2", "ge4", "in1"), c("ge2", "p3", "ge4", "in2"), c("ge4", "out", "ge3", "in")]));
    expect(wires(built.cables)).toEqual(expect.arrayContaining(["ge1.out>ge2z1.in", "ge1.out>ge2z2.in", "ge2z1.out>ge4.in1", "ge1.out>ge4.in2"]));
  });

  it("flattens a Block in a Block, and its knob through both", () => {
    const outer: BlockContent = {
      inputs: [
        { id: "p1", label: "In", hint: "audio" },
        { id: "p2", label: "Tone", hint: "mod", knob: { module: "ge5", param: "p2" } },
      ],
      outputs: [{ id: "p3", label: "Out", hint: "audio" }],
      modules: [block("ge5", fat(), 1, 1, "Inner")],
      cables: [c(BLOCK_IN, "p1", "ge5", "p1"), c(BLOCK_IN, "p2", "ge5", "p2"), c("ge5", "p3", BLOCK_OUT, "p3")],
      frame,
    };
    const patch = chain(outer, { pages: [{ name: "", knobs: [{ module: "ge2", param: "p2" }, null, null, null] }] });
    const built = builtDocument(patch);
    expect(built.modules.map((x) => x.id).sort()).toEqual(["ge1", "ge2z5z1", "ge2z5z2", "ge3"]);
    expect(wires(built.cables)).toEqual(expect.arrayContaining(["ge1.out>ge2z5z1.in", "ge2z5z2.out>ge3.in"]));
    expect(built.modules.find((x) => x.id === "ge2z5z1")!.name).toBe("Fat Filter: Inner: Low-pass");
    expect(built.pages[0].knobs[0]).toEqual({ module: "ge2z5z1", param: "cutoff", label: { module: "Fat Filter", setting: "Tone" } });
    const result = compile(patch, abstractionLibrary);
    expect(result.diagnostics).toEqual([]);
    expect(result.knobSlots.map((s) => s.param)).toEqual(["ge2z5z1-cutoff"]);
    // The Organelle's screen calls the knob by the Block's name and its port's, the name
    // trimmed to fit as a module's is.
    expect(result.files["main.pd"]).toContain("Fat Fil Tone \\$1 Hz");
  });

  it("takes out what is bypassed inside, and passes a bypassed Block on from its first input to its first output", () => {
    const content = fat();
    content.modules[1] = { ...content.modules[1], bypassed: true };
    expect(wires(builtDocument(chain(content)).cables)).toEqual(expect.arrayContaining(["ge1.out>ge2z1.in", "ge2z1.out>ge3.in"]));
    const bypassed = chain();
    bypassed.modules[1] = { ...bypassed.modules[1], bypassed: true };
    const built = builtDocument(bypassed);
    expect(built.modules.map((x) => x.id)).toEqual(["ge1", "ge3"]);
    expect(wires(built.cables)).toEqual(["ge1.out>ge3.in", "ge1.out>ge3.in@R"]);
  });

  it("carries stereo out of a Block like any module", () => {
    const content: BlockContent = {
      inputs: [{ id: "p1", label: "In", hint: "audio" }],
      outputs: [{ id: "p2", label: "Out", hint: "audio" }],
      modules: [m("ge1", "fx-reverb", 1, 1)],
      cables: [c(BLOCK_IN, "p1", "ge1", "in"), c("ge1", "out", BLOCK_OUT, "p2")],
      frame,
    };
    const lp = m("ge4", "filter-lp", 50, 4);
    const built = builtDocument(doc([saw, block("ge2", content, 50, 10), lp, out], [c("ge1", "out", "ge2", "p1"), c("ge2", "p2", "ge4", "in"), c("ge4", "out", "ge3", "in")]));
    // The Low-pass after it runs twice.
    expect(built.modules.map((x) => x.id)).toContain("ge4r");
    expect(wires(built.cables)).toEqual(expect.arrayContaining(["ge2z1.out>ge4.in", "ge2z1.out@R>ge4r.in"]));
  });

  it("runs a unison group it holds where the Block is", () => {
    const content = fat();
    content.groups = [{ id: "ge5", area: { x: 0, y: 0, width: 4, height: 5 }, size: 3 }];
    content.frame = { x: -1, y: -1, width: 12, height: 8 };
    const result = compile(chain(content), abstractionLibrary);
    expect(result.diagnostics).toEqual([]);
    expect(Object.keys(result.files)).toContain("ge-unison-ge2z5.pd");
    expect(result.files["voice.pd"]).toContain("clone ge-unison-ge2z5 3 \\$1");
    // A Block that holds one, in a group, is a group in a group.
    const nested = chain(content, { groups: [{ id: "ge9", area: { x: 2, y: -1, width: 6, height: 6 }, size: 2 }] });
    expect(compile(nested, abstractionLibrary).diagnostics.map((d) => d.code)).toContain("misplaced");
  });

  it("says what is wrong inside of the Block, by its name", () => {
    const content = fat();
    content.modules.push(m("ge3", "audio-out", 6, 4));
    const result = compile(chain(content), abstractionLibrary);
    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: "misplaced", module: "ge2", message: expect.stringContaining("Fat Filter: Audio Out") })]);
  });

  it("counts a Block as one part of the CPU estimate", () => {
    const parts = estimateCpu(chain()).parts;
    const part = parts.find((p) => p.module === "ge2")!;
    expect(part.name).toBe("Fat Filter");
    expect(part.copies).toBe(2);
    expect(parts.some((p) => p.module.startsWith("ge2z"))).toBe(false);
  });

  it("reloads when its insides change, not when its knob is turned", () => {
    const patch = chain();
    expect(structureKey(ops.setParam(patch, "ge2", "p2", 2000))).toBe(structureKey(patch));
    const content = fat();
    content.cables = content.cables.filter((x) => x.to.port !== "cutoff");
    expect(structureKey(chain(content))).not.toBe(structureKey(patch));
  });

  it("compiles the same patch when modules are put in a Block", () => {
    const { doc: blocked, id } = makeBlock(basicSynth, new Set(["ge2", "ge3"]));
    expect(id).not.toBeNull();
    const [before, after] = [compile(basicSynth, abstractionLibrary), compile(blocked, abstractionLibrary)];
    expect(after.diagnostics).toEqual([]);
    for (const file of ["main.pd", "voice.pd"]) {
      const names = (text: string) => objectBoxes(text).map((b) => b.name).sort();
      expect(names(after.files[file]), file).toEqual(names(before.files[file]));
    }
    const values = (r: typeof before) => r.params.map((p) => [p.receiver.replace(/^ge[0-9z]+-/, ""), p.value]).sort();
    expect(values(after)).toEqual(values(before));
    expect(after.knobSlots).toHaveLength(before.knobSlots.length);
  });
});
