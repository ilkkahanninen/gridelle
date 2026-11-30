import { describe, expect, it } from "vitest";
import { blockDef, defOf } from "../modules/block";
import { addBlockPort, blockDocument, makeBlock, moveBlockPort, removeBlockPort, renameBlockPort, setBlockKnob, unpackBlock, withBlockDocument } from "./block";
import * as ops from "./ops";
import { parseBlock, parseDocument, serializeBlock, serializeDocument } from "./serialize";
import { BLOCK_IN, BLOCK_OUT, DOCUMENT_VERSION, type BlockContent, type Cable, type ModuleInstance, type PatchDocument } from "./types";

const c = (from: string, fromPort: string, to: string, toPort: string): Cable => ({ from: { module: from, port: fromPort }, to: { module: to, port: toPort } });
const wires = (cables: Cable[]) => cables.map((w) => `${w.from.module}.${w.from.port}>${w.to.module}.${w.to.port}`).sort();

/** A Low-pass into a Soft Clip, its In, Cutoff (with the knob) and Out on the shelves. */
const fat = (): BlockContent => ({
  inputs: [
    { id: "p1", label: "In", hint: "audio" },
    { id: "p2", label: "Cutoff", hint: "mod", knob: { module: "ge1", param: "cutoff" } },
  ],
  outputs: [{ id: "p3", label: "Out", hint: "audio" }],
  modules: [
    { id: "ge1", type: "filter-lp", x: 1, y: 1, params: { cutoff: 800 } },
    { id: "ge2", type: "shaper-soft", x: 4, y: 1, params: {} },
  ],
  cables: [c(BLOCK_IN, "p1", "ge1", "in"), c(BLOCK_IN, "p2", "ge1", "cutoff"), c("ge1", "out", "ge2", "in"), c("ge2", "out", BLOCK_OUT, "p3")],
  frame: { x: 0, y: 0, width: 8, height: 5 },
});

/** A Saw in the voices into the Fat Filter Block, into Audio Out outside them. */
const patch = (content = fat()): PatchDocument => ({
  version: DOCUMENT_VERSION,
  name: "Test",
  voices: 2,
  voiceArea: { x: -1, y: -1, width: 40, height: 40 },
  modules: [
    { id: "ge1", type: "osc-saw", x: 0, y: 0, params: {} },
    { id: "ge2", type: "block", name: "Fat Filter", x: 3, y: 0, params: {}, block: content },
    { id: "ge3", type: "audio-out", x: 50, y: 0, params: {} },
  ],
  cables: [c("ge1", "out", "ge2", "p1"), c("ge2", "p3", "ge3", "in")],
  pages: [{ name: "", knobs: [{ module: "ge2", param: "p2" }, null, null, null] }],
});
const block = (doc: PatchDocument) => doc.modules.find((m) => m.id === "ge2")!;

describe("a Block's definition", () => {
  it("has a row for each port, and the inner setting as its knob under the port's name", () => {
    const def = defOf(block(patch()))!;
    expect(def.name).toBe("Fat Filter");
    expect(def.inputs.map((p) => [p.id, p.label, p.param])).toEqual([["p1", "In", undefined], ["p2", "Cutoff", "p2"]]);
    expect(def.outputs.map((p) => p.label)).toEqual(["Out"]);
    expect(def.params).toHaveLength(1);
    expect(def.params[0]).toMatchObject({ id: "p2", label: "Cutoff", unit: "Hz", min: 20, max: 18000 });
    expect(def.height).toBe(2);
    // The same object while it holds the same.
    expect(defOf(block(patch()))).not.toBe(def);
    const one = block(patch());
    expect(defOf(one)).toBe(defOf(one));
  });

  it("runs once for the whole patch when something it holds must", () => {
    const content = fat();
    content.modules.push({ id: "ge3", type: "audio-out", x: 1, y: 3, params: {} });
    expect(blockDef({ block: content }).place).toBe("outside");
    expect(blockDef({ block: fat() }).place).toBeUndefined();
  });

  it("starts empty from the browser", () => {
    const { doc, id } = ops.addModule(patch(), "block", { x: 10, y: 10 });
    const made = doc.modules.find((m) => m.id === id)!;
    expect(made.block).toMatchObject({ inputs: [], outputs: [], modules: [], cables: [] });
    expect(defOf(made)!.height).toBe(1);
  });
});

describe("a Block's knobs", () => {
  it("show and set the inner setting, one value from either side", () => {
    const doc = patch();
    expect(ops.paramValue(block(doc), "p2")).toBe(800);
    const turned = ops.setParam(doc, "ge2", "p2", 2000);
    expect(block(turned).block!.modules[0].params.cutoff).toBe(2000);
    expect(ops.paramValue(block(turned), "p2")).toBe(2000);
    // Kept in the inner setting's range, and nothing when nothing changes.
    expect(ops.paramValue(block(ops.setParam(doc, "ge2", "p2", 99999)), "p2")).toBe(18000);
    expect(ops.setParam(turned, "ge2", "p2", 2000)).toBe(turned);
  });

  it("reach through a Block in a Block", () => {
    const outer: BlockContent = {
      inputs: [{ id: "p1", label: "Tone", hint: "mod", knob: { module: "ge9", param: "p2" } }],
      outputs: [],
      modules: [{ id: "ge9", type: "block", x: 1, y: 1, params: {}, block: fat() }],
      cables: [c(BLOCK_IN, "p1", "ge9", "p2")],
      frame: { x: 0, y: 0, width: 8, height: 5 },
    };
    const doc = patch(outer);
    expect(defOf(block(doc))!.params[0]).toMatchObject({ id: "p1", label: "Tone", unit: "Hz" });
    const turned = ops.setParam(doc, "ge2", "p1", 440);
    expect(block(turned).block!.modules[0].block!.modules[0].params.cutoff).toBe(440);
  });
});

describe("editing a Block's insides", () => {
  it("is a document of its own: the frame for the voice area, the shelves as the Block's ports", () => {
    const doc = patch();
    const view = blockDocument(doc, ["ge2"])!;
    expect(view.voiceArea).toEqual({ x: 0, y: 0, width: 8, height: 5 });
    expect(view.blockView?.inputs.map((p) => p.id)).toEqual(["p1", "p2"]);
    expect(wires(view.cables)).toContain("voices.p1>ge1.in");
    // The same object until something changes, and nothing changes when nothing is done.
    expect(blockDocument(doc, ["ge2"])).toBe(view);
    expect(withBlockDocument(doc, ["ge2"], view)).toBe(doc);
    expect(blockDocument(doc, [])).toBe(doc);
    expect(blockDocument(doc, ["ge1"])).toBeNull();
  });

  it("takes an edit there back into the Block", () => {
    const doc = patch();
    const view = blockDocument(doc, ["ge2"])!;
    const { doc: added, id } = ops.addModule(view, "amp", { x: 6, y: 1 });
    expect(id).not.toBeNull();
    const back = withBlockDocument(doc, ["ge2"], ops.connect(added, { module: "ge2", port: "out" }, { module: id!, port: "in" }));
    const content = block(back).block!;
    expect(content.modules.map((m) => m.type)).toEqual(["filter-lp", "shaper-soft", "amp"]);
    expect(wires(content.cables)).toContain(`ge2.out>${id}.in`);
    // Shelf cables are stored as the Block's own.
    expect(wires(content.cables)).toContain("in.p1>ge1.in");
  });

  it("cables to and from the shelves, a Block's input straight to an output too", () => {
    const view = blockDocument(patch(), ["ge2"])!;
    const rewired = ops.connect(view, { module: "ge1", port: "out" }, { module: BLOCK_OUT, port: "p3" });
    expect(wires(rewired.cables)).toContain("ge1.out>out.p3");
    expect(wires(rewired.cables)).not.toContain("ge2.out>out.p3");
    const through = ops.connect(view, { module: "voices", port: "p1" }, { module: BLOCK_OUT, port: "p3" });
    expect(wires(through.cables)).toContain("voices.p1>out.p3");
    // Moving modules about inside leaves such a cable be.
    expect(wires(ops.moveModules(through, new Set(["ge2"]), { x: 0, y: 1 }).cables)).toContain("voices.p1>out.p3");
  });

  it("keeps everything in the frame, where one that runs once may be too", () => {
    const view = blockDocument(patch(), ["ge2"])!;
    expect(ops.canPlace(view, "audio-out", { x: 6, y: 2 })).toBe(true);
    expect(ops.canPlace(view, "amp", { x: 20, y: 20 })).toBe(false);
  });
});

describe("a Block's ports, made by example", () => {
  it("an input from a setting's input brings the setting as its knob", () => {
    const empty = { ...fat(), inputs: [], outputs: [], cables: [c("ge1", "out", "ge2", "in")] };
    const doc = { ...patch(empty), cables: [], pages: [] };
    const { doc: one, port } = addBlockPort(doc, ["ge2"], "in", { module: "ge2", port: "drive" });
    expect(port).toBe("p1");
    expect(block(one).block!.inputs).toEqual([{ id: "p1", label: "Drive", hint: "mod", knob: { module: "ge2", param: "drive" } }]);
    expect(wires(block(one).block!.cables)).toContain("in.p1>ge2.drive");
    expect(defOf(block(one))!.params.map((p) => p.label)).toEqual(["Drive"]);
    // A plain input, and one with a name taken, numbered.
    const two = addBlockPort(one, ["ge2"], "in", { module: "ge1", port: "in" }).doc;
    expect(block(two).block!.inputs[1]).toEqual({ id: "p2", label: "In", hint: "audio" });
    // An output from an output; a port of the wrong side is none.
    const three = addBlockPort(two, ["ge2"], "out", { module: "ge2", port: "out" }).doc;
    expect(block(three).block!.outputs).toEqual([{ id: "p3", label: "Out", hint: "audio" }]);
    expect(addBlockPort(three, ["ge2"], "out", { module: "ge1", port: "in" }).port).toBeNull();
  });

  it("an input made from an input that had a cable takes its place", () => {
    const { doc } = addBlockPort(patch(), ["ge2"], "in", { module: "ge2", port: "in" });
    const cables = wires(block(doc).block!.cables);
    expect(cables).toContain("in.p4>ge2.in");
    expect(cables).not.toContain("ge1.out>ge2.in");
  });

  it("are renamed, moved and taken off, with their cables on both sides and their knob page", () => {
    const doc = patch();
    expect(block(renameBlockPort(doc, ["ge2"], "p2", "Tone")).block!.inputs[1].label).toBe("Tone");
    expect(block(moveBlockPort(doc, ["ge2"], "p2", -1)).block!.inputs.map((p) => p.id)).toEqual(["p2", "p1"]);
    expect(moveBlockPort(doc, ["ge2"], "p1", -1)).toBe(doc);
    const gone = removeBlockPort(doc, ["ge2"], "p2");
    expect(block(gone).block!.inputs.map((p) => p.id)).toEqual(["p1"]);
    expect(wires(block(gone).block!.cables)).not.toContain("in.p2>ge1.cutoff");
    expect(gone.pages[0].knobs[0]).toBeNull();
    const out = removeBlockPort(doc, ["ge2"], "p3");
    expect(wires(out.cables)).toEqual(["ge1.out>ge2.p1"]);
  });

  it("an input's knob is shown or not; without its inner module it is gone", () => {
    const doc = patch();
    const off = setBlockKnob(doc, ["ge2"], "p2", false);
    expect(block(off).block!.inputs[1].knob).toBeUndefined();
    expect(off.pages[0].knobs[0]).toBeNull();
    expect(block(setBlockKnob(off, ["ge2"], "p2", true)).block!.inputs[1].knob).toEqual({ module: "ge1", param: "cutoff" });
    // In is cabled to no setting: it can have no knob.
    expect(setBlockKnob(doc, ["ge2"], "p1", true)).toBe(doc);
    const view = blockDocument(doc, ["ge2"])!;
    const deleted = withBlockDocument(doc, ["ge2"], ops.removeModules(view, new Set(["ge1"])));
    expect(block(deleted).block!.inputs[1].knob).toBeUndefined();
    expect(deleted.pages[0].knobs[0]).toBeNull();
  });
});

describe("Blocks and unison groups", () => {
  const grouped = (): PatchDocument => {
    const content = fat();
    content.groups = [{ id: "ge5", area: { x: 0, y: 0, width: 4, height: 5 }, size: 3 }];
    content.frame = { x: -1, y: -1, width: 10, height: 7 };
    return { ...patch(content), groups: [{ id: "ge7", area: { x: 10, y: 0, width: 6, height: 6 }, size: 2 }] };
  };

  it("a Block holding a group cannot go into one", () => {
    const doc = grouped();
    expect(ops.moveModules(doc, new Set(["ge2"]), { x: 8, y: 1 }, true)).toBe(doc);
    expect(ops.wrapProblem(doc, new Set(["ge2"]))).toMatch(/holds a unison group/);
  });

  it("nor can a group be made in a Block that is in a group", () => {
    // The group's inside is x 3 to 6 and y 0 to 3, where the Block is.
    const doc = { ...patch(), groups: [{ id: "ge7", area: { x: 2, y: -1, width: 6, height: 6 }, size: 2 }] };
    const view = blockDocument(doc, ["ge2"])!;
    expect(view.blockView?.inGroup).toBe(true);
    expect(ops.wrapProblem(view, new Set(["ge1"]))).toMatch(/Block is in a unison group/);
  });
});

describe("saving and copying a Block", () => {
  it("reads back what was saved", () => {
    const doc = patch();
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
    const broken = JSON.parse(serializeDocument(doc));
    broken.modules[1].block.inputs[0].label = 7;
    expect(() => parseDocument(JSON.stringify(broken))).toThrow(/damaged/);
  });

  it("keeps a Block in the library as it is, and refuses what is not one", () => {
    const one = block(patch());
    expect(parseBlock(serializeBlock(one))).toEqual(one);
    expect(() => parseBlock(serializeDocument(patch()))).toThrow(/not a Gridelle Block/);
    expect(() => parseBlock(JSON.stringify({ version: DOCUMENT_VERSION, kind: "block", module: { ...one, block: undefined } }))).toThrow(/damaged/);
  });

  it("copies its insides with it", () => {
    const doc = patch();
    const { doc: pasted, ids } = ops.pasteModules(doc, ops.copyModules(doc, new Set(["ge2"]))!, { x: 3, y: 10 });
    const copy = pasted.modules.find((m) => m.id === ids[0]) as ModuleInstance;
    expect(copy.block).toEqual(block(doc).block);
    expect(defOf(copy)!.inputs.map((p) => p.label)).toEqual(["In", "Cutoff"]);
  });
});

describe("making a Block of modules, and unpacking it", () => {
  // Saw → Low-pass → Soft Clip → Audio Out, an LFO on the Low-pass's Modulation, and its
  // Cutoff on a knob page.
  const chain = (): PatchDocument => ({
    version: DOCUMENT_VERSION,
    name: "Test",
    voices: 2,
    voiceArea: { x: -1, y: -1, width: 40, height: 40 },
    modules: [
      { id: "ge1", type: "osc-saw", x: 0, y: 0, params: {} },
      { id: "ge2", type: "filter-lp", x: 3, y: 0, params: { cutoff: 700 } },
      { id: "ge3", type: "shaper-soft", x: 5, y: 0, params: {} },
      { id: "ge4", type: "audio-out", x: 50, y: 0, params: {} },
      { id: "ge5", type: "lfo", x: 0, y: 4, params: {} },
    ],
    cables: [c("ge1", "out", "ge2", "in"), c("ge2", "out", "ge3", "in"), c("ge3", "out", "ge4", "in"), c("ge5", "out", "ge2", "mod")],
    pages: [{ name: "", knobs: [{ module: "ge2", param: "cutoff" }, null, null, null] }],
  });
  /** The cables by the types they join, which stay when ids do not. */
  const byType = (doc: PatchDocument) => {
    const type = (id: string) => doc.modules.find((m) => m.id === id)?.type ?? id;
    return doc.cables.map((w) => `${type(w.from.module)}.${w.from.port}>${type(w.to.module)}.${w.to.port}`).sort();
  };

  it("makes a port of every cable that crosses, and a knob of a setting on a page", () => {
    const { doc, id } = makeBlock(chain(), new Set(["ge2", "ge3"]));
    expect(id).toBe("ge6");
    const made = doc.modules.find((m) => m.id === id)!;
    const content = made.block!;
    expect(content.modules.map((m) => [m.id, m.x, m.y])).toEqual([["ge2", 1, 1], ["ge3", 3, 1]]);
    expect(content.inputs.map((p) => [p.label, p.knob?.param])).toEqual([["In", undefined], ["Modulation", "mod"], ["Cutoff", "cutoff"]]);
    expect(content.outputs.map((p) => p.label)).toEqual(["Out"]);
    expect(wires(doc.cables)).toEqual(["ge1.out>ge6.p1", "ge5.out>ge6.p2", "ge6.p3>ge4.in"]);
    expect(wires(content.cables)).toEqual(["ge2.out>ge3.in", "ge3.out>out.p3", "in.p1>ge2.in", "in.p2>ge2.mod", "in.p4>ge2.cutoff"]);
    expect(doc.pages[0].knobs[0]).toEqual({ module: "ge6", param: "p4" });
    expect(ops.paramValue(made, "p4")).toBe(700);
    // Nothing that was refused: a group, or modules in different places.
    expect(makeBlock(chain(), new Set(["ge1", "ge4"])).id).toBeNull();
  });

  it("unpacks to the patch it was made from", () => {
    const original = chain();
    const { doc, id } = makeBlock(original, new Set(["ge2", "ge3"]));
    const { doc: back, ids } = unpackBlock(doc, id!);
    expect(ids).toHaveLength(2);
    expect(back.modules.some((m) => m.block)).toBe(false);
    expect(byType(back)).toEqual(byType(original));
    const lp = back.modules.find((m) => m.type === "filter-lp")!;
    expect(back.pages[0].knobs[0]).toEqual({ module: lp.id, param: "cutoff" });
    expect(lp.params.cutoff).toBe(700);
  });
});
