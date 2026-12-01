import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { basicSynth } from "../core/fixtures";
import { containerOf, MAIN, VOICE } from "../core/model/area";
import { parseDocument, serializeDocument } from "../core/model/serialize";
import { moduleDefs } from "../core/modules/registry";
import { createServer } from "./server";

/*
 * The server as a client meets it: its tools called over the protocol, on presets in a
 * folder of the test's own.
 */

let dir: string;
let client: Client;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "gridelle-mcp-"));
  const [here, there] = InMemoryTransport.createLinkedPair();
  await createServer({ presets: dir, exports: path.join(dir, "Exports") }).connect(there);
  client = new Client({ name: "test", version: "0" });
  await client.connect(here);
});

afterEach(async () => {
  await client.close();
  await fs.rm(dir, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; failed: boolean }> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return { text: content.map((part) => part.text).join("\n"), failed: result.isError === true };
}

/** A tool's answer, which must not be a refusal. */
async function ok(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const { text, failed } = await call(name, args);
  expect(failed, text).toBe(false);
  return text;
}

const saved = async (name: string) => parseDocument(await fs.readFile(path.join(dir, `${name}.gridelle`), "utf8"));

describe("the catalogue", () => {
  it("lists every module type, and finds one by another name", async () => {
    const all = await ok("list_modules");
    for (const def of moduleDefs) expect(all).toContain(`  ${def.type}: `);
    expect(await ok("list_modules", { query: "vca" })).toContain("amp: Amp");
  });

  it("describes a module's ports and settings by the ids the edits take", async () => {
    const [filter] = JSON.parse(await ok("describe_modules", { types: ["filter-lp"] }));
    expect(filter.inputs.map((p: { id: string }) => p.id)).toEqual(["in", "cutoff", "mod", "res", "tracking"]);
    expect(filter.inputs[1]).toMatchObject({ multipliesSetting: "cutoff", restsAt: 1 });
    expect(filter.inputs[2]).toMatchObject({ addsTo: "cutoff", amountSetting: "mod" });
    expect(filter.settings.find((s: { id: string }) => s.id === "cutoff")).toMatchObject({ unit: "Hz" });
    const refused = await call("describe_modules", { types: ["lowpass"] });
    expect(refused.failed).toBe(true);
  });
});

describe("a patch", () => {
  it("must be open before it is edited", async () => {
    const { text, failed } = await call("get_patch");
    expect(failed).toBe(true);
    expect(text).toContain("new_patch");
  });

  it("is built in one call, by the names given on the way, and saved where the editor lists presets", async () => {
    await ok("new_patch", { name: "Pluck", empty: true });
    const report = await ok("edit_patch", {
      operations: [
        { op: "add", type: "osc-saw", as: "saw", where: "voices" },
        { op: "add", type: "filter-lp", as: "filter", after: "saw.out", set: { cutoff: "2.5 kHz", res: 0.4 }, name: "LP" },
        { op: "add", type: "amp", as: "amp", after: "filter.out" },
        { op: "add", type: "env-adsr", as: "env", where: "voices", set: { release: "1 s" } },
        { op: "connect", from: "env.out", to: "amp.cv" },
        { op: "add", type: "fx-reverb", as: "verb", where: "outside" },
        { op: "connect", from: "amp.out", to: "verb.in" },
        { op: "add", type: "audio-out", after: "verb.out" },
        { op: "knob", page: 1, knob: 1, setting: "filter.cutoff" },
        { op: "page_name", page: 1, name: "Tone" },
        { op: "patch", voices: 6, transposeOctaves: -1, transposeSemitones: 2 },
      ],
    });
    expect(report).toContain("No problems.");
    expect(report).toMatch(/Organelle CPU: about \d+ %/);

    const patch = JSON.parse(await ok("get_patch"));
    expect(patch.unsavedChanges).toBe(true);
    expect(patch.voices).toEqual({ mode: "poly", count: 6 });
    expect(patch.transpose).toEqual({ octaves: -1, semitones: 2 });
    const where = Object.fromEntries(patch.modules.map((m: { type: string; in: string }) => [m.type, m.in]));
    expect(where).toEqual({ "osc-saw": "voices", "filter-lp": "voices", amp: "voices", "env-adsr": "voices", "fx-reverb": "outside", "audio-out": "outside" });
    const filter = patch.modules.find((m: { type: string }) => m.type === "filter-lp");
    expect(filter).toMatchObject({ name: "LP", settings: { cutoff: 2500, res: 0.4 } });
    expect(patch.cables).toContain(`${filter.id}.out -> ${patch.modules.find((m: { type: string }) => m.type === "amp").id}.in`);
    expect(patch.knobPages).toEqual([{ page: 1, name: "Tone", knobs: [`${filter.id}.cutoff`, null, null, null] }]);

    expect(await ok("save_patch")).toContain("Pluck.gridelle");
    const doc = await saved("Pluck");
    expect(doc.modules).toHaveLength(6);
    expect(JSON.parse(await ok("get_patch")).unsavedChanges).toBe(false);
    expect(await ok("list_presets")).toContain("Pluck");
  });

  it("is left as it was when one operation of a list cannot be done", async () => {
    await ok("new_patch");
    const before = JSON.parse(await ok("get_patch"));
    const { text, failed } = await call("edit_patch", {
      operations: [
        { op: "add", type: "lfo", as: "lfo", where: "voices" },
        { op: "connect", from: "lfo.nothing", to: "ge1.fine" },
      ],
    });
    expect(failed).toBe(true);
    expect(text).toContain("Operation 2 (connect)");
    expect(text).toContain("has the outputs");
    const after = JSON.parse(await ok("get_patch"));
    expect(after.modules).toEqual(before.modules);
    expect(after.unsavedChanges).toBe(false);
  });

  it("says why an edit is refused", async () => {
    await ok("new_patch");
    const refusal = async (operation: Record<string, unknown>) => {
      const { text, failed } = await call("edit_patch", { operations: [operation] });
      expect(failed, text).toBe(true);
      return text;
    };
    // ge1 is the saw, ge2 the amp and ge4 Audio Out, which is outside the voices.
    expect(await refusal({ op: "connect", from: "ge2.out", to: "ge1.fine" })).toContain("feedback loop");
    expect(await refusal({ op: "add", type: "audio-out", where: "voices" })).toContain("runs once");
    expect(await refusal({ op: "add", type: "lfo" })).toContain("Say where");
    expect(await refusal({ op: "add", type: "low pass", where: "voices" })).toContain("filter-lp");
    expect(await refusal({ op: "set", module: "ge1", values: { cutoff: 100 } })).toContain("Its settings are");
    expect(await refusal({ op: "knob", page: 1, knob: 1, setting: "ge1.mode" })).toContain("a choice");
    expect(await refusal({ op: "connect", from: "voices.pitch", to: "ge4.level" })).toContain("voice area");
  });

  it("grows the voice area for a module there is no room for, and keeps what is outside outside", async () => {
    await ok("new_patch");
    await ok("edit_patch", { operations: Array.from({ length: 8 }, () => ({ op: "add", type: "filter-lp", where: "voices" })) });
    await ok("save_patch", { replace: true });
    const doc = await saved("New patch");
    expect(doc.modules).toHaveLength(12);
    for (const module of doc.modules) expect(containerOf(doc, module)).toBe(module.type === "audio-out" ? MAIN : VOICE);
    expect(JSON.parse(await ok("get_patch")).problems.filter((p: { severity: string }) => p.severity === "error")).toEqual([]);
  });

  it("puts modules in a unison group, whose Index spreads them", async () => {
    await ok("new_patch");
    const report = await ok("edit_patch", {
      operations: [
        { op: "group", modules: ["ge1"], copies: 5, as: "stack" },
        { op: "connect", from: "stack.index", to: "ge1.fine" },
        { op: "set", module: "ge1", values: { fine: 12 } },
      ],
    });
    expect(report).toContain("of 5 copies");
    const patch = JSON.parse(await ok("get_patch"));
    expect(patch.groups).toMatchObject([{ copies: 5, in: "voices" }]);
    expect(patch.modules.find((m: { id: string }) => m.id === "ge1").in).toBe(patch.groups[0].id);
    expect(patch.problems).toEqual([]);
  });

  it("takes an edit back", async () => {
    await ok("new_patch");
    await ok("edit_patch", { operations: [{ op: "remove", modules: ["ge3"] }] });
    expect(JSON.parse(await ok("get_patch")).modules).toHaveLength(3);
    await ok("undo");
    expect(JSON.parse(await ok("get_patch")).modules).toHaveLength(4);
    expect((await call("undo")).failed).toBe(true);
  });
});

describe("presets", () => {
  beforeEach(() => fs.writeFile(path.join(dir, "Basic Synth.gridelle"), serializeDocument(basicSynth)));

  it("are opened by name and written over when saved", async () => {
    expect(JSON.parse(await ok("open_patch", { name: "basic synth" })).name).toBe("Basic Synth");
    await ok("edit_patch", { operations: [{ op: "patch", voices: 2 }] });
    await ok("save_patch");
    expect((await saved("Basic Synth")).voices).toBe(2);
  });

  it("are not replaced by a patch that only has their name, nor left with changes unsaved, unless told to", async () => {
    await ok("new_patch", { name: "Basic Synth" });
    const refused = await call("save_patch");
    expect(refused.failed).toBe(true);
    expect(refused.text).toContain("replace: true");
    expect((await saved("Basic Synth")).modules).toEqual(basicSynth.modules);

    await ok("edit_patch", { operations: [{ op: "patch", voices: 1 }] });
    expect((await call("open_patch", { name: "Basic Synth" })).failed).toBe(true);
    await ok("open_patch", { name: "Basic Synth", discard: true });
  });
});

describe("an export", () => {
  it("is the compiler's files, in a folder that is written into again only when it is Gridelle's", async () => {
    await ok("new_patch", { name: "My Patch" });
    const folder = path.join(dir, "Exports", "My_Patch");
    expect(await ok("export_patch")).toContain(folder);
    const files = await fs.readdir(folder);
    expect(files).toEqual(expect.arrayContaining(["main.pd", "voice.pd", "ge-voice.pd", "ge-osc-saw.pd"]));

    // A module taken out takes its file with it, and a file of the user's own stays.
    await fs.writeFile(path.join(folder, "notes.txt"), "mine");
    await ok("edit_patch", { operations: [{ op: "remove", modules: ["ge3"] }] });
    await ok("export_patch");
    const again = await fs.readdir(folder);
    expect(again).toContain("notes.txt");
    expect(again).not.toContain("ge-env-adsr.pd");

    await fs.rm(path.join(folder, "ge-voice.pd"));
    expect((await call("export_patch")).failed).toBe(true);
  });

  it("says which sound files it lacks", async () => {
    await ok("new_patch", { empty: true });
    await ok("edit_patch", { operations: [{ op: "add", type: "osc-wavetable", where: "voices", as: "osc" }, { op: "add", type: "audio-out", after: "osc.out" }] });
    expect(await ok("export_patch")).toContain("ge-wave-a.wav");
  });
});
