import { z } from "zod";
import { AREA_BORDER, containerAt, containerOf, groupsOf, interior, MAIN, shelfPorts, VOICE, VOICE_NOTES } from "../core/model/area";
import { blockProblem, makeBlock, unpackBlock } from "../core/model/block";
import * as ops from "../core/model/ops";
import { KNOBS_PER_PAGE, MAX_PAGES, MAX_TAPE_SECONDS, MAX_TRANSPOSE_OCTAVES, MAX_TRANSPOSE_SEMITONES, MAX_UNISON, MAX_VOICES, MIN_UNISON, MIN_VOICES, SAMPLE_SLOTS, sampleLetter, type Area, type ModuleId, type PatchDocument, type PortRef } from "../core/model/types";
import { defOf } from "../core/modules/block";
import { clampParam, formatParam, parseParam } from "../core/modules/params";
import { getModuleDef } from "../core/modules/registry";
import { searchModules } from "../core/modules/search";
import type { ModuleDef, ParamDef } from "../core/modules/types";
import { wavetableBank } from "../core/wavetables/banks";
import { containerName, OUTSIDE, portText, takesKnob, VOICES } from "./describe";
import { ToolError } from "./session";

/*
 * The edits a caller can ask for, as a list that is done whole or not at all. Each is one of
 * the editor's own operations (`core/model/ops.ts`), which keep a patch valid; what is added
 * here is saying why when one of them refuses, and finding a place on the grid for a module
 * whose caller does not look at the grid.
 */

const moduleRef = z.string().describe("A module's id (ge3), or the name an earlier operation of this call gave with `as`");
const portRef = z.string().describe('A port as "<module>.<port>": "ge1.out", "voices.pitch"');
const values = z
  .record(z.string(), z.union([z.number(), z.string()]))
  .describe('Settings by id. A number in the setting\'s own unit, or text as the editor shows it ("1.2 kHz", "2.5 s"); a choice by its option\'s name.');
const alias = z.string().describe("A name to call the new module by in the operations after this one");

export const operation = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add"),
    type: z.string().describe("A module type from list_modules"),
    as: alias.optional(),
    where: z.string().optional().describe('"voices" (once per voice), "outside" (once for the patch), or a unison group\'s id: a free place is found there, and the container grows when it is full'),
    after: portRef.optional().describe("Instead of `where`: an output to cable the new module's first input to. It lands beside that module, in between when the output has cables"),
    before: portRef.optional().describe("Instead of `where`: an input to cable the new module's first output to, in between when the input has a cable"),
    x: z.number().int().optional().describe("Instead of `where`: the grid cell of its top-left corner, with y"),
    y: z.number().int().optional(),
    name: z.string().optional().describe("A name of its own, 20 characters at most: what the Organelle's screen calls its settings by"),
    set: values.optional(),
    text: z.string().optional().describe("A comment's text"),
  }),
  z.object({ op: z.literal("remove"), modules: z.array(moduleRef).min(1).describe("Modules and unison groups; a group goes with what is in it") }),
  z.object({ op: z.literal("connect"), from: portRef.describe("An output"), to: portRef.describe("An input; the cable it has is replaced") }),
  z.object({ op: z.literal("disconnect"), to: portRef.describe("The input whose cable goes") }),
  z.object({ op: z.literal("set"), module: moduleRef, values }),
  z.object({ op: z.literal("rename"), module: moduleRef, name: z.string().describe("Empty for the name of its type") }),
  z.object({ op: z.literal("follow_note"), input: portRef.describe("An input with followsNote"), on: z.boolean().describe("false: the input no longer follows the played note while it has no cable") }),
  z.object({ op: z.literal("bypass"), modules: z.array(moduleRef).min(1), on: z.boolean() }),
  z.object({
    op: z.literal("move"),
    modules: z.array(moduleRef).min(1),
    dx: z.number().int(),
    dy: z.number().int(),
    leave: z.boolean().optional().describe("true: the modules may leave their container. Otherwise it grows with them"),
  }),
  z.object({
    op: z.literal("knob"),
    page: z.number().int().min(1).max(MAX_PAGES),
    knob: z.number().int().min(1).max(KNOBS_PER_PAGE),
    setting: z.string().nullable().describe('"<module>.<setting>" to put on the Organelle knob, or null to clear it'),
  }),
  z.object({ op: z.literal("page_name"), page: z.number().int().min(1).max(MAX_PAGES), name: z.string() }),
  z.object({
    op: z.literal("patch"),
    name: z.string().optional(),
    voices: z.number().int().min(MIN_VOICES).max(MAX_VOICES).optional(),
    mode: z.enum(["poly", "mono"]).optional(),
    priority: z.enum(["last", "low", "high"]).optional().describe("Mono: which held key sounds"),
    legato: z.boolean().optional(),
    channels: z.enum(["stereo", "mono"]).optional(),
    transposeOctaves: z.number().int().min(-MAX_TRANSPOSE_OCTAVES).max(MAX_TRANSPOSE_OCTAVES).optional().describe("Added to every note before any module gets it"),
    transposeSemitones: z.number().int().min(-MAX_TRANSPOSE_SEMITONES).max(MAX_TRANSPOSE_SEMITONES).optional(),
  }),
  z.object({
    op: z.literal("group"),
    modules: z.array(moduleRef).min(1).describe("Modules in one container to put in a new unison group"),
    copies: z.number().int().min(MIN_UNISON).max(MAX_UNISON).optional(),
    as: alias.optional(),
  }),
  z.object({ op: z.literal("ungroup"), group: moduleRef }),
  z.object({ op: z.literal("copies"), group: moduleRef, copies: z.number().int().min(MIN_UNISON).max(MAX_UNISON) }),
  z.object({
    op: z.literal("sample"),
    slot: z.string().describe("A to H"),
    tape: z.number().positive().max(MAX_TAPE_SECONDS).optional().describe("A blank tape of this many seconds"),
    wavetable: z.string().optional().describe("A wavetable id from list_wavetables"),
  }).describe("Fill a sample slot with a tape or a wavetable, or with neither empty it"),
  z.object({ op: z.literal("wavetable"), module: moduleRef, bank: z.string().describe("A wavetable id from list_wavetables") }).describe("Give a Wavetable oscillator a wavetable, in whichever slot has room"),
  z.object({ op: z.literal("comment"), module: moduleRef, text: z.string() }),
  z.object({ op: z.literal("make_block"), modules: z.array(moduleRef).min(1), as: alias.optional(), name: z.string().optional() }),
  z.object({ op: z.literal("unpack_block"), block: moduleRef }),
]);

export type Operation = z.infer<typeof operation>;

interface Edit {
  doc: PatchDocument;
  /** The names given with `as`, and the ids they stand for. */
  names: Map<string, ModuleId>;
}

const MODULE_ID = /^ge[0-9a-z]+$/;

function nameIt(edit: Edit, name: string | undefined, id: ModuleId): void {
  if (name === undefined) return;
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name) || MODULE_ID.test(name) || name === VOICES || name === OUTSIDE) {
    throw new ToolError(`${JSON.stringify(name)} cannot be a name for \`as\`: use letters, digits, - and _, and nothing that could be a module's id.`);
  }
  if (edit.names.has(name)) throw new ToolError(`The name ${name} is given twice.`);
  edit.names.set(name, id);
}

const idOf = (edit: Edit, ref: string): string => edit.names.get(ref) ?? ref;

const called = (doc: PatchDocument, id: ModuleId): string => {
  const module = doc.modules.find((m) => m.id === id);
  const def = module && defOf(module);
  return module && def ? `${id} (${ops.moduleName(module, def)})` : id;
};

function moduleOf(edit: Edit, ref: string) {
  const id = idOf(edit, ref);
  const module = edit.doc.modules.find((m) => m.id === id);
  const def = module && defOf(module);
  if (!module || !def) {
    const has = edit.doc.modules.map((m) => called(edit.doc, m.id)).join(", ");
    throw new ToolError(`There is no module ${ref}. ${has ? `The patch has ${has}.` : "The patch has no modules."}`);
  }
  return { module, def, id };
}

function groupOf(edit: Edit, ref: string) {
  const id = idOf(edit, ref);
  const group = groupsOf(edit.doc).find((g) => g.id === id);
  if (!group) throw new ToolError(`There is no unison group ${ref}.`);
  return group;
}

/** Modules and groups by reference, as the set of ids the operations take. */
function idsOf(edit: Edit, refs: string[], groups = false): Set<ModuleId> {
  return new Set(
    refs.map((ref) => {
      const id = idOf(edit, ref);
      if (groups && groupsOf(edit.doc).some((g) => g.id === id)) return id;
      return moduleOf(edit, ref).id;
    }),
  );
}

function portOf(edit: Edit, text: string): PortRef {
  const dot = text.lastIndexOf(".");
  if (dot <= 0 || dot === text.length - 1) throw new ToolError(`${JSON.stringify(text)} is not a port: write "<module>.<port>", as in "ge1.out".`);
  return { module: idOf(edit, text.slice(0, dot)), port: text.slice(dot + 1) };
}

/** The ports a module, or a container's shelf, has on one side: for saying what there is when a port is not. */
function portsOf(doc: PatchDocument, id: string, side: "inputs" | "outputs"): string {
  const module = doc.modules.find((m) => m.id === id);
  const shelf = side === "outputs" ? shelfPorts(doc, id) : null;
  const ports = shelf ? shelf.map((p) => p.id) : side === "inputs" && id === VOICE_NOTES.module ? [VOICE_NOTES.port] : ((module && defOf(module)?.[side].map((p) => p.id)) ?? null);
  if (!ports) return `There is no module ${id}.`;
  return `${id} has ${ports.length > 0 ? `the ${side} ${ports.join(", ")}` : `no ${side}`}.`;
}

function settingOf(def: ModuleDef, id: string, of: string): ParamDef {
  const param = def.params.find((p) => p.id === id);
  if (!param) throw new ToolError(`${of} has no setting ${JSON.stringify(id)}. ${def.params.length > 0 ? `Its settings are ${def.params.map((p) => p.id).join(", ")}.` : "It has no settings."}`);
  return param;
}

/** A setting's value as asked for, in its own unit: a number, a choice's option, or text as the editor shows a value. */
function valueOf(param: ParamDef, asked: number | string): number {
  if (param.options) {
    const index = typeof asked === "number" ? asked : param.options.findIndex((option) => option.toLowerCase() === asked.trim().toLowerCase());
    if (!Number.isInteger(index) || index < 0 || index >= param.options.length) {
      throw new ToolError(`${param.label} is a choice of ${param.options.join(", ")}, not ${JSON.stringify(asked)}.`);
    }
    return index;
  }
  const value = typeof asked === "number" ? asked : parseParam(param, asked);
  if (value === null || !Number.isFinite(value)) throw new ToolError(`${JSON.stringify(asked)} is not a value for ${param.label}${param.unit ? `, which is in ${param.unit}` : ""}.`);
  return value;
}

/** Set a module's settings, and say which of them were out of range. */
function setValues(edit: Edit, ref: string, asked: Record<string, number | string>): string[] {
  const notes: string[] = [];
  for (const [id, wanted] of Object.entries(asked)) {
    const { module, def } = moduleOf(edit, ref);
    const param = settingOf(def, id, called(edit.doc, module.id));
    const value = valueOf(param, wanted);
    edit.doc = ops.setParam(edit.doc, module.id, id, value);
    const kept = clampParam(param, value);
    if (kept !== value) notes.push(`${id} is ${formatParam(param, kept)}: ${wanted} is outside ${param.min} to ${param.max}${param.unit ? ` ${param.unit}` : ""}${param.step ? `, in steps of ${param.step}` : ""}`);
  }
  return notes;
}

const rectOf = (doc: PatchDocument, key: string): Area | undefined => (key === VOICE ? doc.voiceArea : groupsOf(doc).find((g) => g.id === key)?.area);

/**
 * A free place for a new module in a container: the nearest to `near`, or without it the
 * first going down each column from the left; outside, from the right of the voice area.
 */
function freeCell(doc: PatchDocument, def: ModuleDef, key: string, near?: ops.Cell): ops.Cell | null {
  const fits = (cell: ops.Cell) => ops.canPlace(doc, def.type, cell) && containerAt(doc, { ...cell, width: def.width, height: def.height }) === key;
  const region = key === MAIN ? { x: doc.voiceArea.x + doc.voiceArea.width, y: doc.voiceArea.y, width: 200, height: Math.max(doc.voiceArea.height, def.height, 6) } : interior(rectOf(doc, key)!);
  let best: ops.Cell | null = null;
  let distance = Infinity;
  for (let x = region.x; x + def.width <= region.x + region.width; x++) {
    for (let y = region.y; y + def.height <= region.y + region.height; y++) {
      if (!fits({ x, y })) continue;
      if (!near) return { x, y };
      const away = (x - near.x) ** 2 + (y - near.y) ** 2;
      if (away < distance) [best, distance] = [{ x, y }, away];
    }
  }
  return best;
}

/** Put a new module in a container, which grows to the right (and down, for a tall tile) when it has no room. */
function placeIn(doc: PatchDocument, def: ModuleDef, key: string, near?: ops.Cell): { doc: PatchDocument; id: ModuleId } {
  let room = doc;
  let cell = freeCell(room, def, key, near);
  if (!cell && key !== MAIN) {
    const rect = rectOf(doc, key)!;
    const grown = { ...rect, width: Math.max(rect.width, 2 * AREA_BORDER) + def.width, height: Math.max(rect.height, def.height + 2 * AREA_BORDER) };
    room = ops.resizeContainer(doc, key === VOICE ? ops.VOICE_AREA : key, grown);
    cell = freeCell(room, def, key, near);
  }
  const added = cell && ops.addModule(room, def.type, cell);
  if (!added?.id) throw new ToolError(`There is no room for ${def.name} ${key === MAIN ? "outside the voices" : `in ${containerName(key)}`}. Give it a cell with x and y.`);
  return { doc: added.doc, id: added.id };
}

/**
 * Add a module by cabling it to a port, as dropping it on the port does in the editor
 * (`ops.addModuleAtPort`). There the user sees where it lands; here nobody does, so where the
 * editor would put it down in another container for want of room beside the port, it stays
 * in the port's container, which grows for it. A module that runs once goes outside as ever.
 */
function addAtPort(doc: PatchDocument, def: ModuleDef, target: ops.PortTarget): { doc: PatchDocument; id: ModuleId | null } {
  const plan = ops.planPortDrop(doc, def.type, target);
  const host = doc.modules.find((m) => m.id === target.module);
  const home = host && containerOf(doc, host);
  if (!plan || !home || plan.push || def.place === "outside" || containerAt(doc, { ...plan.at, width: def.width, height: def.height }) === home) {
    return ops.addModuleAtPort(doc, def.type, target);
  }
  const placed = placeIn(doc, def, home, plan.at);
  // The plan's cables name the new module by the id it was to get, which is the one it got.
  return { doc: plan.cables.reduce((next, cable) => ops.connect(next, cable.from, cable.to), placed.doc), id: placed.id };
}

function add(edit: Edit, op: Extract<Operation, { op: "add" }>): string {
  const def = getModuleDef(op.type);
  if (!def) {
    const near = searchModules(op.type).slice(0, 3).map((d) => d.type);
    throw new ToolError(`There is no module type ${JSON.stringify(op.type)}.${near.length > 0 ? ` Did you mean ${near.join(", ")}?` : ""} See list_modules.`);
  }
  const cell = op.x !== undefined && op.y !== undefined ? { x: op.x, y: op.y } : null;
  if ((op.x === undefined) !== (op.y === undefined)) throw new ToolError("A cell is both x and y.");
  const ways = [op.where, op.after, op.before, cell].filter((way) => way !== undefined && way !== null).length;
  if (ways !== 1) {
    throw new ToolError(`Say where ${def.name} goes, one way: where ("voices", "outside" or a unison group), after an output, before an input, or x and y.`);
  }

  let id: ModuleId;
  if (op.after !== undefined || op.before !== undefined) {
    const side = op.after !== undefined ? "out" : "in";
    const port = portOf(edit, (op.after ?? op.before)!);
    const { module } = moduleOf(edit, port.module);
    const host = defOf(module)!;
    if (!(side === "out" ? host.outputs : host.inputs).some((p) => p.id === port.port)) throw new ToolError(portsOf(edit.doc, port.module, side === "out" ? "outputs" : "inputs"));
    const added = addAtPort(edit.doc, def, { ...port, side });
    if (!added.id) throw new ToolError(`${def.name} has no ${side === "out" ? "input" : "output"} to cable to ${portText(port)}.`);
    edit.doc = added.doc;
    id = added.id;
  } else if (cell) {
    const added = ops.addModule(edit.doc, op.type, cell);
    if (!added.id) {
      throw new ToolError(`${def.name} (${def.width} by ${def.height} cells) does not fit at ${cell.x},${cell.y}: a tile is there, or a container's border${def.place === "outside" ? ", or the inside of a container, where a module that runs once cannot be" : ""}.`);
    }
    edit.doc = added.doc;
    id = added.id;
  } else {
    const where = idOf(edit, op.where!);
    const key = where === VOICES ? VOICE : where === OUTSIDE ? MAIN : where;
    if (key !== VOICE && key !== MAIN && !groupsOf(edit.doc).some((g) => g.id === key)) {
      throw new ToolError(`${JSON.stringify(op.where)} is not a place: "voices", "outside" or a unison group's id.`);
    }
    if (key !== MAIN && def.place === "outside") throw new ToolError(`${def.name} runs once for the whole patch, so it goes outside the voices and the unison groups.`);
    ({ doc: edit.doc, id } = placeIn(edit.doc, def, key));
  }

  nameIt(edit, op.as, id);
  if (op.name !== undefined) edit.doc = ops.renameModule(edit.doc, id, op.name);
  if (op.text !== undefined) {
    if (!def.comment) throw new ToolError(`Only a comment has text, and ${def.name} is not one.`);
    edit.doc = ops.setCommentText(edit.doc, id, op.text);
  }
  const notes = op.set ? setValues(edit, id, op.set) : [];
  const placed = edit.doc.modules.find((m) => m.id === id)!;
  const where = containerName(containerOf(edit.doc, placed));
  return [`${id} is the new ${def.name}, ${where === OUTSIDE ? "outside the voices" : `in ${where}`} at ${placed.x},${placed.y}`, ...notes].join("; ");
}

function connect(edit: Edit, op: Extract<Operation, { op: "connect" }>): string {
  const [from, to] = [portOf(edit, op.from), portOf(edit, op.to)];
  const problem = ops.connectionProblem(edit.doc, from, to);
  if (problem === "That port does not exist.") throw new ToolError(`${problem} ${portsOf(edit.doc, from.module, "outputs")} ${portsOf(edit.doc, to.module, "inputs")}`);
  if (problem) throw new ToolError(problem);
  const replaced = edit.doc.cables.find((c) => c.to.module === to.module && c.to.port === to.port);
  edit.doc = ops.connect(edit.doc, from, to);
  const same = replaced && replaced.from.module === from.module && replaced.from.port === from.port;
  return `${portText(from)} -> ${portText(to)}${same ? " (was there already)" : replaced ? `, in place of the cable from ${portText(replaced.from)}` : ""}`;
}

function apply(edit: Edit, op: Operation): string {
  const { doc } = edit;
  switch (op.op) {
    case "add":
      return add(edit, op);
    case "connect":
      return connect(edit, op);
    case "remove": {
      edit.doc = ops.removeModules(doc, idsOf(edit, op.modules, true));
      return `removed ${op.modules.join(", ")}`;
    }
    case "disconnect": {
      const to = portOf(edit, op.to);
      const cable = doc.cables.find((c) => c.to.module === to.module && c.to.port === to.port);
      if (!cable) throw new ToolError(`${portText(to)} has no cable.`);
      edit.doc = ops.disconnect(doc, cable);
      return `took the cable from ${portText(cable.from)} out of ${portText(to)}`;
    }
    case "set": {
      const notes = setValues(edit, op.module, op.values);
      return [`set ${Object.keys(op.values).join(", ")} of ${idOf(edit, op.module)}`, ...notes].join("; ");
    }
    case "rename": {
      const { def, id } = moduleOf(edit, op.module);
      edit.doc = ops.renameModule(doc, id, op.name);
      return `${id} is called ${ops.moduleName(edit.doc.modules.find((m) => m.id === id)!, def)}`;
    }
    case "follow_note": {
      const port = portOf(edit, op.input);
      const { def, id } = moduleOf(edit, port.module);
      const input = def.inputs.find((p) => p.id === port.port);
      if (!input) throw new ToolError(portsOf(doc, id, "inputs"));
      if (!input.precord) throw new ToolError(`${portText(port)} does not follow the played note: only an input with followsNote does.`);
      edit.doc = ops.setPrecord(doc, id, port.port, op.on);
      return `${portText(port)} ${op.on ? `follows the note's ${input.precord} while it has no cable` : "no longer follows the note"}`;
    }
    case "bypass": {
      // The editor's switch goes by the selection: off for all when any plays. Here each is said.
      const differing = new Set([...idsOf(edit, op.modules)].filter((id) => Boolean(doc.modules.find((m) => m.id === id)?.bypassed) !== op.on));
      edit.doc = ops.toggleBypass(doc, differing);
      return `${op.modules.join(", ")} ${op.on ? "bypassed" : "playing"}`;
    }
    case "move": {
      const ids = idsOf(edit, op.modules);
      edit.doc = ops.moveModules(doc, ids, { x: op.dx, y: op.dy }, op.leave ?? false);
      if (edit.doc === doc && (op.dx !== 0 || op.dy !== 0)) {
        throw new ToolError(`${op.modules.join(", ")} cannot move by ${op.dx},${op.dy}: a tile would land on another, or where it may not be${op.leave ? " (across a container's edge)" : ""}.`);
      }
      return `moved ${op.modules.join(", ")} by ${op.dx},${op.dy}`;
    }
    case "knob": {
      const slot = { page: op.page - 1, knob: op.knob - 1 };
      if (op.setting === null) {
        edit.doc = ops.assignKnob(doc, slot, null);
        return `cleared knob ${op.knob} of page ${op.page}`;
      }
      const ref = portOf(edit, op.setting);
      const { def, id } = moduleOf(edit, ref.module);
      const param = settingOf(def, ref.port, called(doc, id));
      if (!takesKnob(param)) throw new ToolError(`${param.label} is ${param.options ? "a choice" : "a typed number"}, which cannot go on an Organelle knob.`);
      edit.doc = ops.assignKnob(doc, slot, { module: id, param: param.id });
      return `knob ${op.knob} of page ${op.page} is ${ops.settingName(doc.modules.find((m) => m.id === id)!, def, param)}`;
    }
    case "page_name":
      edit.doc = ops.renamePage(doc, op.page - 1, op.name);
      return `page ${op.page} is called ${op.name || ops.defaultPageName(op.page - 1)}`;
    case "patch": {
      let next = doc;
      if (op.name !== undefined) {
        if (!op.name.trim()) throw new ToolError("A patch's name cannot be empty.");
        if (op.name !== doc.name) next = { ...next, name: op.name };
      }
      if (op.voices !== undefined) next = ops.setVoices(next, op.voices);
      next = ops.setVoicing(next, { ...(op.mode ? { mode: op.mode } : {}), ...(op.priority ? { priority: op.priority } : {}), ...(op.legato !== undefined ? { legato: op.legato } : {}) });
      if (op.channels) next = ops.setStereo(next, op.channels === "stereo");
      next = ops.setTranspose(next, { ...(op.transposeOctaves !== undefined ? { octaves: op.transposeOctaves } : {}), ...(op.transposeSemitones !== undefined ? { semitones: op.transposeSemitones } : {}) });
      edit.doc = next;
      return "changed the patch's settings";
    }
    case "group": {
      const ids = idsOf(edit, op.modules);
      const problem = ops.wrapProblem(doc, ids);
      if (problem) throw new ToolError(problem);
      const wrapped = ops.wrapInGroup(doc, ids);
      if (!wrapped.id) throw new ToolError("There is no room to draw a unison group round those modules.");
      edit.doc = op.copies !== undefined ? ops.setGroupSize(wrapped.doc, wrapped.id, op.copies) : wrapped.doc;
      nameIt(edit, op.as, wrapped.id);
      return `${wrapped.id} is the new unison group, of ${groupsOf(edit.doc).find((g) => g.id === wrapped.id)!.size} copies`;
    }
    case "ungroup": {
      const group = groupOf(edit, op.group);
      edit.doc = ops.ungroup(doc, new Set([group.id])).doc;
      return `took away the unison group ${group.id}; what was in it stays`;
    }
    case "copies": {
      const group = groupOf(edit, op.group);
      edit.doc = ops.setGroupSize(doc, group.id, op.copies);
      return `${group.id} runs ${op.copies} copies`;
    }
    case "sample": {
      const slot = op.slot.trim().toUpperCase().charCodeAt(0) - 65;
      if (op.slot.trim().length !== 1 || slot < 0 || slot >= SAMPLE_SLOTS) throw new ToolError(`A sample slot is a letter from A to ${sampleLetter(SAMPLE_SLOTS - 1)}.`);
      if (op.tape !== undefined && op.wavetable !== undefined) throw new ToolError("A slot holds a tape or a wavetable, not both.");
      if (op.wavetable !== undefined && !wavetableBank(op.wavetable)) throw new ToolError(`There is no wavetable ${JSON.stringify(op.wavetable)}. See list_wavetables.`);
      const sample = op.tape !== undefined ? ({ kind: "tape", seconds: op.tape } as const) : op.wavetable !== undefined ? ({ kind: "wavetable", bank: op.wavetable } as const) : null;
      edit.doc = ops.setSample(doc, slot, sample);
      return `sample ${sampleLetter(slot)} is ${sample ? (sample.kind === "tape" ? `a tape of ${sample.seconds} s` : `the wavetable ${sample.bank}`) : "empty"}`;
    }
    case "wavetable": {
      const { module, def, id } = moduleOf(edit, op.module);
      if (def.sample !== "wavetable") throw new ToolError(`${called(doc, id)} does not play a wavetable.`);
      if (!wavetableBank(op.bank)) throw new ToolError(`There is no wavetable ${JSON.stringify(op.bank)}. See list_wavetables.`);
      edit.doc = ops.setWavetable(doc, id, op.bank);
      const now = ops.sampleAt(edit.doc, ops.paramValue(edit.doc.modules.find((m) => m.id === id) ?? module, "sample"));
      if (now?.kind !== "wavetable" || now.bank !== op.bank) throw new ToolError("Every sample slot is in use, so there is none for another wavetable.");
      return `${id} plays the wavetable ${op.bank}`;
    }
    case "comment": {
      const { def, id } = moduleOf(edit, op.module);
      if (!def.comment) throw new ToolError(`${called(doc, id)} is not a comment.`);
      edit.doc = ops.setCommentText(doc, id, op.text);
      return `wrote the comment ${id}`;
    }
    case "make_block": {
      const ids = idsOf(edit, op.modules);
      const problem = blockProblem(doc, ids);
      if (problem) throw new ToolError(problem);
      const made = makeBlock(doc, ids);
      if (!made.id) throw new ToolError("Those modules could not be put in a Block.");
      edit.doc = op.name !== undefined ? ops.renameModule(made.doc, made.id, op.name) : made.doc;
      nameIt(edit, op.as, made.id);
      const def = defOf(edit.doc.modules.find((m) => m.id === made.id)!)!;
      return `${made.id} is the new Block, with the inputs ${def.inputs.map((p) => `${p.id} (${p.label})`).join(", ") || "none"} and the outputs ${def.outputs.map((p) => `${p.id} (${p.label})`).join(", ") || "none"}`;
    }
    case "unpack_block": {
      const { module, id } = moduleOf(edit, op.block);
      if (!module.block) throw new ToolError(`${called(doc, id)} is not a Block.`);
      const unpacked = unpackBlock(doc, id);
      edit.doc = unpacked.doc;
      return `unpacked ${id} into ${unpacked.ids.join(", ") || "nothing"}`;
    }
  }
}

/**
 * Do the operations in order on `doc`. All of them, or none: the first that cannot be done
 * throws, saying which it was, and the patch is as it was.
 */
export function applyOperations(doc: PatchDocument, operations: Operation[]): { doc: PatchDocument; notes: string[] } {
  const edit: Edit = { doc, names: new Map() };
  const notes: string[] = [];
  operations.forEach((op, index) => {
    try {
      notes.push(`${index + 1}. ${apply(edit, op)}`);
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      throw new ToolError(`Operation ${index + 1} (${op.op}) cannot be done: ${error.message} Nothing was changed.`);
    }
  });
  return { doc: edit.doc, notes };
}
