import { describe, expect, it } from "vitest";
import { abstractionLibrary } from "../pdlib";
import { abstractionInterface, objectBoxes, objectClasses } from "../pd/inspect";
import { isPdObject } from "../pd/vanilla049";
import { getModuleDef, KEYBOARD_ABSTRACTION, TRANSPOSE_ABSTRACTION, moduleDefs, SYNC_INPUT, SYNC_MODE_PARAM, VOICE_ABSTRACTION } from "./registry";
import type { ModuleDef, PortDef } from "./types";

describe("module registry", () => {
  it("has unique types and port/param ids", () => {
    expect(new Set(moduleDefs.map((d) => d.type)).size).toBe(moduleDefs.length);
    for (const def of moduleDefs) {
      for (const ids of [def.inputs, def.outputs, def.params].map((list) => list.map((p) => p.id))) {
        expect(new Set(ids).size, `${def.type} ids ${ids}`).toBe(ids.length);
      }
    }
  });

  it("gives every parameter a usable range", () => {
    for (const def of moduleDefs) {
      for (const p of def.params) {
        const where = `${def.type}.${p.id}`;
        expect(p.min, where).toBeLessThan(p.max);
        expect(p.default, where).toBeGreaterThanOrEqual(p.min);
        expect(p.default, where).toBeLessThanOrEqual(p.max);
        if (p.curve === "exp") expect(p.min, `${where} exp needs min > 0`).toBeGreaterThan(0);
      }
    }
  });

  it("numbers the options of a choice from zero", () => {
    const choices = moduleDefs.flatMap((def) => def.params.filter((p) => p.options).map((p) => [def.type, p] as const));
    expect(choices.length).toBeGreaterThan(0);
    for (const [type, p] of choices) {
      const where = `${type}.${p.id}`;
      expect(p.options!.length, where).toBeGreaterThan(1);
      expect([p.min, p.max, p.step, p.curve], where).toEqual([0, p.options!.length - 1, 1, "lin"]);
      // A listing order lists every option once.
      if (p.order) expect([...p.order].sort((a, b) => a - b), where).toEqual(p.options!.map((_, i) => i));
    }
  });

  // An oscillator has a second abstraction, which runs while its Sync input has a cable, and a
  // Reverb one per algorithm, all with the same inlets, outlets and receivers. A loopback
  // module (a Feedback) is two: its inlets and receivers in one, its outlets in the other.
  // A comment has none: it is not in the patch. Nor has a Block: its insides take its place.
  type Side = "whole" | "in" | "out";
  const abstractions = moduleDefs
    .filter((def) => !def.comment && !def.block)
    .flatMap((def): (readonly [string, ModuleDef, Side])[] => [
      [def.pd, def, def.loopback ? "in" : "whole"],
      ...(def.loopback ? [[def.loopback, def, "out"] as const] : []),
      ...(def.syncPd ? [[def.syncPd, def, "whole"] as const] : []),
      ...(def.variants?.pd.slice(1) ?? []).map((pd) => [pd, def, "whole"] as const),
    ]);
  it.each(abstractions)(
    "%s matches its module",
    (pd, whole, side) => {
      const text = abstractionLibrary[pd];
      expect(text, `${pd}.pd exists in pd-lib/modules`).toBeDefined();
      const actual = abstractionInterface(text);
      // The side of a loopback module that has none of them has no inputs, outputs or settings.
      const def = { ...whole, ...(side === "in" ? { outputs: [] } : side === "out" ? { inputs: [], params: [] } : {}) };
      // The inlets for voice signals, which are not ports, come before those of the inputs.
      // A note port is a control inlet or outlet, every other port a signal one, in the
      // order of the ports, left to right: Pd numbers them by where they are.
      // A stereo port is two of them, left then right.
      const kind = (port: PortDef) => Array<string>(port.stereo ? 2 : 1).fill(port.kind === "notes" ? "control" : "signal");
      expect(actual.inlets).toEqual([...(def.voiceInlets ?? []).map(() => "signal"), ...def.inputs.flatMap(kind)]);
      expect(actual.outlets).toEqual(def.outputs.flatMap(kind));
      // Two boxes at the same place would leave Pd's order to chance.
      expect(new Set(objectBoxes(text).filter((b) => /^(in|out)let~?$/.test(b.name)).map((b) => `${b.name.slice(0, 3)}:${b.x}`)).size).toBe(
        actual.inlets.length + actual.outlets.length,
      );
      // Notes go to and from the keyboard and the voices, which are outside the voice area.
      if ([...def.inputs, ...def.outputs].some((port) => port.kind === "notes")) expect(def.place, def.type).toBe("outside");
      for (const port of [...def.inputs, ...def.outputs]) if (port.kind === "notes") expect(port.hint, def.type).toBe("notes");
      // A value that is built into the patch arrives as an argument, not at a receiver.
      expect(actual.params.sort()).toEqual(def.params.filter((p) => !p.argument).map((p) => p.id).sort());
      def.params.filter((p) => p.argument).forEach((_param, i) => expect(text, `uses its argument ${i + 2}`).toContain(`\\$${i + 2}`));
    },
  );

  it("picks a module's abstraction by a choice it has, and fades the settings another choice ignores", () => {
    for (const def of moduleDefs.filter((d) => d.variants)) {
      const choice = def.params.find((p) => p.id === def.variants!.param);
      expect(choice?.options, def.type).toHaveLength(def.variants!.pd.length);
      expect(def.variants!.pd[0], def.type).toBe(def.pd);
    }
    for (const def of moduleDefs) {
      for (const param of def.params.filter((p) => p.onlyWhen)) {
        const choice = def.params.find((p) => p.id === param.onlyWhen!.param);
        expect(choice?.options, `${def.type} ${param.id}`).toBeDefined();
        for (const value of param.onlyWhen!.values) expect(choice!.options![value], `${def.type} ${param.id}`).toBeDefined();
      }
    }
    expect(getModuleDef("fx-reverb")!.params.find((p) => p.id === "algorithm")!.options).toEqual(["Schroeder", "Room", "Hall", "Cavern"]);
  });

  it("gives a module with a synced abstraction a Sync input and the choice of how it restarts", () => {
    const synced = moduleDefs.filter((def) => def.syncPd);
    expect(synced.map((def) => def.type).sort()).toEqual(["osc-pulse", "osc-saw", "osc-sine", "osc-tri", "osc-wavetable"]);
    for (const def of synced) {
      expect(def.inputs.map((p) => p.id), def.type).toContain(SYNC_INPUT);
      expect(def.params.find((p) => p.id === SYNC_MODE_PARAM)?.options, def.type).toEqual(["Band-limited", "Plain"]);
    }
  });

  it("normalled pairs name real inputs", () => {
    for (const def of moduleDefs) {
      for (const pair of def.normalled ?? []) {
        for (const port of pair) expect(def.inputs.map((p) => p.id)).toContain(port);
      }
    }
  });

  it("puts a modulation input right after the input it moves, in the rows layout", () => {
    const pairs = moduleDefs.flatMap((def) =>
      def.inputs.flatMap((port, i) => (port.modulates ? [[def.type, def.layout, def.inputs[i - 1]?.id, port.modulates] as const] : [])),
    );
    expect(pairs.length).toBeGreaterThan(0);
    for (const [type, layout, above, moves] of pairs) {
      expect(`${type}: ${layout} ${above}`).toBe(`${type}: rows ${moves}`);
    }
  });

  it("ties an input to a real setting, and each setting to one input at most", () => {
    for (const def of moduleDefs) {
      const tied = def.inputs.flatMap((port) => (port.param ? [port.param] : []));
      expect(new Set(tied).size, def.type).toBe(tied.length);
      for (const id of tied) expect(def.params.map((p) => p.id), def.type).toContain(id);
    }
  });

  it("rests an unpatched input at a value only where nothing else feeds it", () => {
    const resting = moduleDefs.flatMap((def) => def.inputs.filter((port) => port.unpatched !== undefined));
    expect(resting.length).toBeGreaterThan(0);
    // Where such an input also follows the voice, the resting value is for when that is switched off.
    for (const port of resting.filter((port) => port.precord)) expect(port.param, port.id).toBeUndefined();
    for (const def of moduleDefs) {
      for (const output of def.outputs) expect([output.param, output.unpatched, output.precord]).toEqual([undefined, undefined, undefined]);
    }
  });

  it("gives every knob a row, and every module with knobs the rows layout", () => {
    for (const def of moduleDefs) {
      // A choice is made in the settings pane, and so is a number typed there.
      const knobs = def.params.filter((p) => !p.options && !p.entry).map((p) => p.id);
      if (knobs.length === 0) continue;
      expect(def.layout, def.type).toBe("rows");
      expect(def.inputs.flatMap((port) => (port.param ? [port.param] : [])).sort(), def.type).toEqual(knobs.sort());
    }
  });

  it("holds the input of a setting at 1 while nothing is patched, and a Mod input at 0", () => {
    // A signal with a level of its own (the Mixer's channels, the Attenuator's In) is silent unpatched.
    const leveled = (port: (typeof moduleDefs)[number]["inputs"][number]) => port.hint === "audio" && !!port.param?.startsWith("level");
    expect(moduleDefs.flatMap((def) => def.inputs.filter(leveled).map((p) => `${def.type}.${p.id}`))).toEqual(
      expect.arrayContaining(["attenuator.in", "mixer.in1"]),
    );
    for (const def of moduleDefs) {
      for (const port of def.inputs) {
        if (!port.param || leveled(port)) continue;
        expect(port.unpatched, `${def.type}.${port.id}`).toBe(port.id === "mod" ? undefined : 1);
      }
    }
  });

  it("makes a rows tile as tall as its rows need", () => {
    const rows = moduleDefs.filter((def) => def.layout === "rows");
    expect(rows.map((def) => def.type)).toEqual(expect.arrayContaining(["env-adsr", "mixer"]));
    for (const def of rows) {
      // A module that grows starts with a single row.
      const count = def.growsWithInputs ? 1 : def.inputs.length;
      expect(def.height, def.type).toBe(Math.ceil((count + 1) / 2));
      expect(def.outputs.length, def.type).toBeLessThanOrEqual(count);
    }
    for (const def of moduleDefs) if (def.growsWithInputs) expect(def.layout, def.type).toBe("rows");
  });

  it("gives every filter with a cutoff the key to follow, and Tracking to say how far", () => {
    // The nine filters, and not the crossovers, whose splits are tone and not per note.
    const filters = moduleDefs.filter((def) => def.params.some((p) => p.id === "tracking"));
    expect(filters.map((def) => def.type).sort()).toEqual(
      ["filter-allpass", "filter-bp", "filter-hp", "filter-ladder", "filter-lp", "filter-notch", "filter-resonator", "filter-soft-hp", "filter-soft-lp"],
    );
    for (const def of filters) {
      expect(def.voiceInlets, def.type).toEqual(["pitch"]);
      // Off unless turned up, so a patch from before it sounds as it did.
      expect(def.params.find((p) => p.id === "tracking"), def.type).toMatchObject({ min: 0, max: 100, default: 0 });
      expect(def.inputs[def.inputs.length - 1].param, def.type).toBe("tracking");
    }
  });

  it("has a voice abstraction with a note inlet and pitch, gate and velocity outlets", () => {
    const voice = abstractionInterface(abstractionLibrary[VOICE_ABSTRACTION]);
    expect(voice).toMatchObject({ controlInlets: 1, signalInlets: 0, signalOutlets: 3, params: [] });
    // The keyboard gives the same three, from every key: its inlet takes the notes main.pd
    // hands on, transposed where the patch says so.
    const keyboard = abstractionInterface(abstractionLibrary[KEYBOARD_ABSTRACTION]);
    expect(keyboard).toMatchObject({ inlets: ["control"], outlets: ["signal", "signal", "signal"], params: [] });
    // The transposition: notes in, notes out.
    const transpose = abstractionInterface(abstractionLibrary[TRANSPOSE_ABSTRACTION]);
    expect(transpose).toMatchObject({ inlets: ["control"], outlets: ["control"], params: [] });
  });
});

describe("pd-lib", () => {
  it.each(Object.entries(abstractionLibrary))("%s only uses objects the Organelle's Pd 0.49 has", (_name, text) => {
    // Abstractions may be built from other abstractions in the library.
    const unknown = objectClasses(text).filter(
      (name) => !isPdObject(name) && !(name in abstractionLibrary),
    );
    expect(unknown).toEqual([]);
  });

  it.each(Object.entries(abstractionLibrary))("%s has no stray semicolon", (_name, text) => {
    // A bare semicolon ends a box, so one inside a comment turns the rest of the comment
    // into a message that Pd tries to deliver when the file loads ("no such object").
    const records = text
      .split(/(?<!\\);/)
      .map((record) => record.trim())
      .filter(Boolean);
    expect(records.filter((record) => !/^#[NXA] /.test(record))).toEqual([]);
  });
});
