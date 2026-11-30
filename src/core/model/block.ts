import { defOf } from "../modules/block";
import { AREA_BORDER, containerOf, groupsOf, tileArea, VOICE_NOTES } from "./area";
import * as ops from "./ops";
import { BLOCK_IN, BLOCK_OUT, type BlockContent, type BlockPort, type Cable, type ModuleId, type ModuleInstance, type PatchDocument, type PortRef } from "./types";

/*
 * Blocks: a patch of its own in one tile (`ModuleInstance.block`). Its insides are edited in
 * a document of their own (`blockDocument`), whose voice area is the Block's frame: the frame's
 * left shelf holds the Block's inputs, under the voice area's pseudo-module, and a right
 * shelf its outputs (`BLOCK_OUT`). Whatever is done there goes back into the Block
 * (`withBlockDocument`). A Block's ports are made by example (`addBlockPort`).
 */

/** The port id of the slot at the end of each shelf of an open Block: a cable dropped there makes a port. */
export const NEW_PORT = "+";

/** The Blocks from the top down to the one open: their ids, each in the one before. */
export type BlockPath = readonly ModuleId[];

/** The Block at a path, or `undefined`. */
export function blockAt(doc: Pick<PatchDocument, "modules">, path: BlockPath): ModuleInstance | undefined {
  let modules = doc.modules;
  let block: ModuleInstance | undefined;
  for (const id of path) {
    block = modules.find((m) => m.id === id && m.block);
    if (!block) return undefined;
    modules = block.block!.modules;
  }
  return block;
}

/** The longest start of `path` that still leads to a Block: what is left open after an edit. */
export function validPath(doc: Pick<PatchDocument, "modules">, path: BlockPath): BlockPath {
  for (let n = path.length; n > 0; n--) if (blockAt(doc, path.slice(0, n))) return n === path.length ? path : path.slice(0, n);
  return path.length === 0 ? path : [];
}

// Shelf cables name `BLOCK_IN` in a Block and the voice area's shelf in its document.
const toView = (c: Cable): Cable => (c.from.module === BLOCK_IN ? { ...c, from: { ...c.from, module: VOICE_NOTES.module } } : c);
const fromView = (c: Cable): Cable => (c.from.module === VOICE_NOTES.module ? { ...c, from: { ...c.from, module: BLOCK_IN } } : c);

interface Made {
  view: PatchDocument;
  inGroup: boolean;
  // What of the patch the view carries, to know when it is out of date.
  name: string | undefined;
  voices: number;
  voicing: PatchDocument["voicing"];
  mono: boolean | undefined;
  samples: PatchDocument["samples"];
}
const views = new WeakMap<BlockContent, Made>();

/**
 * The document a Block's insides are edited in: its modules, cables and groups, the frame as
 * the voice area, and the patch's voices, samples and channels. The same object as long as
 * neither the Block nor those change. The patch itself at the top (an empty path); `null`
 * when the path leads to no Block.
 */
export function blockDocument(doc: PatchDocument, path: BlockPath): PatchDocument | null {
  if (path.length === 0) return doc;
  const block = blockAt(doc, path);
  if (!block?.block) return null;
  const content = block.block;
  const inGroup = path.some((id, at) => {
    const level = at === 0 ? doc : blockDocument(doc, path.slice(0, at));
    const module = level?.modules.find((m) => m.id === id);
    const container = level && module ? containerOf(level, module) : null;
    return !!level && (!!level.blockView?.inGroup || groupsOf(level).some((g) => g.id === container));
  });
  const made = views.get(content);
  if (made && made.inGroup === inGroup && made.name === block.name && made.voices === doc.voices && made.voicing === doc.voicing && made.mono === doc.mono && made.samples === doc.samples) {
    return made.view;
  }
  const view: PatchDocument = {
    version: doc.version,
    name: block.name ?? "Block",
    voices: doc.voices,
    ...(doc.voicing ? { voicing: doc.voicing } : {}),
    ...(doc.mono ? { mono: true } : {}),
    ...(doc.samples ? { samples: doc.samples } : {}),
    voiceArea: content.frame,
    modules: content.modules,
    cables: content.cables.map(toView),
    ...(content.groups ? { groups: content.groups } : {}),
    pages: [],
    blockView: { inputs: content.inputs, outputs: content.outputs, ...(inGroup ? { inGroup } : {}) },
  };
  views.set(content, { view, inGroup, name: block.name, voices: doc.voices, voicing: doc.voicing, mono: doc.mono, samples: doc.samples });
  return view;
}

/**
 * The patch with a Block's insides as `view` has them, `view` being its `blockDocument` after
 * an edit; the patch itself when nothing changed. A sample chosen inside is the patch's.
 */
export function withBlockDocument(doc: PatchDocument, path: BlockPath, view: PatchDocument): PatchDocument {
  if (path.length === 0) return view;
  const block = blockAt(doc, path);
  if (!block?.block || views.get(block.block)?.view === view) return doc;
  const ports = view.blockView ?? { inputs: block.block.inputs, outputs: block.block.outputs };
  const ids = new Set(view.modules.map((m) => m.id));
  const content: BlockContent = {
    // A knob whose module has gone is a knob no more.
    inputs: ports.inputs.map((p) => (p.knob && !ids.has(p.knob.module) ? withoutKnob(p) : p)),
    outputs: ports.outputs,
    modules: view.modules,
    cables: view.cables.map(fromView),
    ...(view.groups?.length ? { groups: view.groups } : {}),
    frame: view.voiceArea,
  };
  const next = updateBlock(doc, path, () => content);
  return withoutLostKnobs(view.samples === doc.samples ? next : { ...next, samples: view.samples });
}

const withoutKnob = ({ knob: _, ...port }: BlockPort): BlockPort => port;

/** The patch with the Block at `path` changed by `change`; the patch itself when it gives the same insides. */
export function updateBlock(doc: PatchDocument, path: BlockPath, change: (content: BlockContent) => BlockContent): PatchDocument {
  const modules = updateIn(doc.modules, path, change);
  return modules === doc.modules ? doc : { ...doc, modules };
}

function updateIn(modules: ModuleInstance[], path: BlockPath, change: (content: BlockContent) => BlockContent): ModuleInstance[] {
  const [id, ...rest] = path;
  const block = modules.find((m) => m.id === id && m.block);
  if (!block) return modules;
  const content = block.block!;
  let next: BlockContent;
  if (rest.length === 0) {
    next = change(content);
  } else {
    const inner = updateIn(content.modules, rest, change);
    next = inner === content.modules ? content : { ...content, modules: inner };
  }
  return next === content ? modules : modules.map((m) => (m === block ? { ...m, block: next } : m));
}

/** The patch's knob pages without the settings that are no longer there (a Block's knob that has gone). */
function withoutLostKnobs(doc: PatchDocument): PatchDocument {
  let changed = false;
  const pages = doc.pages.map((page) => {
    const knobs = page.knobs.map((knob) => {
      if (!knob) return knob;
      const module = doc.modules.find((m) => m.id === knob.module);
      if (module && defOf(module)?.params.some((p) => p.id === knob.param)) return knob;
      changed = true;
      return null;
    });
    return knobs.some((k, i) => k !== page.knobs[i]) ? { ...page, knobs } : page;
  });
  return changed ? { ...doc, pages } : doc;
}

/** The cables of the level a Block is on: the patch's, or the insides of the Block it is in. */
function updateLevelCables(doc: PatchDocument, path: BlockPath, change: (cables: Cable[]) => Cable[]): PatchDocument {
  if (path.length === 0) {
    const cables = change(doc.cables);
    return cables === doc.cables ? doc : { ...doc, cables };
  }
  return updateBlock(doc, path, (content) => {
    const cables = change(content.cables);
    return cables === content.cables ? content : { ...content, cables };
  });
}

/** A free id for a Block's port: `p<n>`. */
function nextPortId(content: BlockContent): string {
  const taken = new Set([...content.inputs, ...content.outputs].map((p) => p.id));
  let n = 1;
  while (taken.has(`p${n}`)) n++;
  return `p${n}`;
}

/** A label not yet on that side of the Block: the one given, or it with a number after it. */
function freeLabel(ports: readonly BlockPort[], label: string): string {
  const taken = new Set(ports.map((p) => p.label));
  if (!taken.has(label)) return label;
  let n = 2;
  while (taken.has(`${label} ${n}`)) n++;
  return `${label} ${n}`;
}

/**
 * A new port of the Block at `path`, made by example from the inner port `inner`: an input
 * (on `"in"`, the left shelf) from an inner module's input, an output (`"out"`) from an inner
 * module's output. It takes that port's name and kind, and a cable to or from it. An input
 * made from a setting's input shows that setting as its knob. Returns the new port's id, or
 * `null` (and the patch as it was) when the inner port is not one of that side's.
 */
export function addBlockPort(doc: PatchDocument, path: BlockPath, side: "in" | "out", inner: PortRef): { doc: PatchDocument; port: string | null } {
  const block = blockAt(doc, path);
  const content = block?.block;
  const module = content?.modules.find((m) => m.id === inner.module);
  const def = module && defOf(module);
  const port = def?.[side === "in" ? "inputs" : "outputs"].find((p) => p.id === inner.port);
  if (!content || !port) return { doc, port: null };
  const id = nextPortId(content);
  const setting = side === "in" && port.param ? def!.params.find((p) => p.id === port.param) : undefined;
  const knob = setting && !setting.options && !setting.entry ? { module: inner.module, param: setting.id } : undefined;
  const made: BlockPort = {
    id,
    label: freeLabel(side === "in" ? content.inputs : content.outputs, port.label),
    hint: port.hint,
    ...(port.kind ? { kind: port.kind } : {}),
    ...(knob ? { knob } : {}),
  };
  const next = updateBlock(doc, path, (c) =>
    side === "in"
      ? {
          ...c,
          inputs: [...c.inputs, made],
          // An input takes one cable: the new one is it.
          cables: [...c.cables.filter((cable) => !(cable.to.module === inner.module && cable.to.port === inner.port)), { from: { module: BLOCK_IN, port: id }, to: inner }],
        }
      : { ...c, outputs: [...c.outputs, made], cables: [...c.cables, { from: inner, to: { module: BLOCK_OUT, port: id } }] },
  );
  return { doc: next, port: id };
}

/** Rename a Block's port. */
export function renameBlockPort(doc: PatchDocument, path: BlockPath, port: string, label: string): PatchDocument {
  const text = label.slice(0, 20);
  return updateBlock(doc, path, (c) => {
    const rename = (ports: BlockPort[]) => (ports.some((p) => p.id === port && p.label !== text) ? ports.map((p) => (p.id === port ? { ...p, label: text } : p)) : ports);
    const [inputs, outputs] = [rename(c.inputs), rename(c.outputs)];
    return inputs === c.inputs && outputs === c.outputs ? c : { ...c, inputs, outputs };
  });
}

/** Move a Block's port up (-1) or down (1) its shelf, and its row on the tile with it. */
export function moveBlockPort(doc: PatchDocument, path: BlockPath, port: string, step: -1 | 1): PatchDocument {
  return updateBlock(doc, path, (c) => {
    const move = (ports: BlockPort[]) => {
      const at = ports.findIndex((p) => p.id === port);
      const to = at + step;
      if (at < 0 || to < 0 || to >= ports.length) return ports;
      const next = [...ports];
      [next[at], next[to]] = [next[to], next[at]];
      return next;
    };
    const [inputs, outputs] = [move(c.inputs), move(c.outputs)];
    return inputs === c.inputs && outputs === c.outputs ? c : { ...c, inputs, outputs };
  });
}

/**
 * Show the setting a Block input is cabled to inside as its knob, or stop showing it. Only
 * an input cabled to a setting's input can have one.
 */
export function setBlockKnob(doc: PatchDocument, path: BlockPath, port: string, on: boolean): PatchDocument {
  const next = updateBlock(doc, path, (c) => {
    const input = c.inputs.find((p) => p.id === port);
    if (!input || on === !!input.knob) return c;
    const knob = on ? knobFor(c, port) : undefined;
    if (on && !knob) return c;
    return { ...c, inputs: c.inputs.map((p) => (p !== input ? p : knob ? { ...p, knob } : withoutKnob(p))) };
  });
  return withoutLostKnobs(next);
}

/** The setting an input of a Block could show as its knob: that of the first setting input it is cabled to inside. */
export function knobFor(content: BlockContent, port: string): BlockPort["knob"] {
  for (const cable of content.cables) {
    if (cable.from.module !== BLOCK_IN || cable.from.port !== port) continue;
    const module = content.modules.find((m) => m.id === cable.to.module);
    const def = module && defOf(module);
    const param = def?.inputs.find((p) => p.id === cable.to.port)?.param;
    const setting = param ? def!.params.find((p) => p.id === param) : undefined;
    if (setting && !setting.options && !setting.entry) return { module: cable.to.module, param: setting.id };
  }
  return undefined;
}

/**
 * Take a port off a Block: its cables inside, and outside on the level the Block is on, go
 * with it, and so does its knob on a knob page.
 */
export function removeBlockPort(doc: PatchDocument, path: BlockPath, port: string): PatchDocument {
  const id = path[path.length - 1];
  const inside = updateBlock(doc, path, (c) => {
    if (![...c.inputs, ...c.outputs].some((p) => p.id === port)) return c;
    return {
      ...c,
      inputs: c.inputs.filter((p) => p.id !== port),
      outputs: c.outputs.filter((p) => p.id !== port),
      cables: c.cables.filter((cable) => !((cable.from.module === BLOCK_IN && cable.from.port === port) || (cable.to.module === BLOCK_OUT && cable.to.port === port))),
    };
  });
  if (inside === doc) return doc;
  const outside = updateLevelCables(inside, path.slice(0, -1), (cables) => {
    const kept = cables.filter((c) => !((c.from.module === id && c.from.port === port) || (c.to.module === id && c.to.port === port)));
    return kept.length === cables.length ? cables : kept;
  });
  return withoutLostKnobs(outside);
}

/** Why the modules `ids` cannot be put in a Block, or `null` if they can. */
export function blockProblem(doc: PatchDocument, ids: ReadonlySet<ModuleId>): string | null {
  if (groupsOf(doc).some((g) => ids.has(g.id))) return "A unison group cannot be put in a Block: select what is in it.";
  const modules = doc.modules.filter((m) => ids.has(m.id) && defOf(m));
  if (modules.length === 0) return "Select the modules to put in a Block.";
  const containers = new Set(modules.map((m) => containerOf(doc, m)));
  if (containers.size > 1 || containers.has(null)) return "The modules are in different places: some in the voice area or a group, some not.";
  return null;
}

/**
 * Put the modules `ids` in a new Block where they were, its tile in the place of the first of
 * them (top to bottom, left to right) and what it is too big for pushed aside. Every cable that crosses into them becomes an input
 * made by example from the input it goes to (one per such input), and every one that leaves
 * them an output, one per output it leaves from. A knob page's knob on one of their settings
 * goes on to that setting's knob on the Block. Returns the Block's id, or `null` and the
 * patch as it was.
 */
export function makeBlock(doc: PatchDocument, ids: ReadonlySet<ModuleId>): { doc: PatchDocument; id: ModuleId | null } {
  if (blockProblem(doc, ids)) return { doc, id: null };
  const modules = doc.modules.filter((m) => ids.has(m.id) && defOf(m));
  const inside = new Set(modules.map((m) => m.id));
  const rects = modules.map((m) => tileArea(doc, m)!);
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  const id = ops.nextModuleId(doc);

  // The insides, a cell in from the frame's corner, as they lay among themselves.
  const content: BlockContent = {
    inputs: [],
    outputs: [],
    modules: modules.map((m) => ({ ...m, x: m.x - left + AREA_BORDER, y: m.y - top + AREA_BORDER })),
    cables: doc.cables.filter((c) => inside.has(c.from.module) && inside.has(c.to.module)),
    frame: { x: 0, y: 0, width: right - left + 2 * AREA_BORDER, height: bottom - top + 2 * AREA_BORDER },
  };
  // The Block takes the place of the first of them, top to bottom and left to right: that
  // much room is free once they have gone.
  const first = [...modules].sort((a, b) => a.y - b.y || a.x - b.x)[0];
  let level: PatchDocument = {
    ...doc,
    modules: [...doc.modules.filter((m) => !inside.has(m.id)), { id, type: "block", x: first.x, y: first.y, params: {}, block: content }],
    cables: doc.cables.filter((c) => !inside.has(c.from.module) && !inside.has(c.to.module)),
  };
  const path = [id];
  const outside: Cable[] = [];
  // In: one port per input fed from outside, made from it.
  for (const cable of doc.cables) {
    if (inside.has(cable.from.module) || !inside.has(cable.to.module)) continue;
    const made = addBlockPort(level, path, "in", cable.to);
    if (!made.port) continue;
    level = made.doc;
    outside.push({ from: cable.from, to: { module: id, port: made.port } });
  }
  // Out: one port per output that feeds something outside.
  const outputs = new Map<string, string>();
  for (const cable of doc.cables) {
    if (!inside.has(cable.from.module) || inside.has(cable.to.module)) continue;
    const key = `${cable.from.module}.${cable.from.port}`;
    let port = outputs.get(key);
    if (!port) {
      const made = addBlockPort(level, path, "out", cable.from);
      if (!made.port) continue;
      level = made.doc;
      port = made.port;
      outputs.set(key, port);
    }
    outside.push({ from: { module: id, port }, to: cable.to });
  }
  level = { ...level, cables: [...level.cables, ...outside] };

  // A knob page's knob on a setting now inside goes on the Block's knob for it, made if need be.
  for (const page of doc.pages) {
    for (const knob of page.knobs) {
      if (!knob || !inside.has(knob.module)) continue;
      const block = blockAt(level, path)!.block!;
      let port = block.inputs.find((p) => p.knob?.module === knob.module && p.knob.param === knob.param)?.id;
      if (!port) {
        const module = block.modules.find((m) => m.id === knob.module);
        const def = module && defOf(module);
        const input = def?.inputs.find((p) => p.param === knob.param);
        if (!input) continue;
        const made = nextPortId(block);
        // Its input cabled to the setting's, unless that has a cable inside already.
        const free = !block.cables.some((c) => c.to.module === knob.module && c.to.port === input.id);
        level = updateBlock(level, path, (c) => ({
          ...c,
          inputs: [...c.inputs, { id: made, label: freeLabel(c.inputs, input.label), hint: input.hint, knob: { module: knob.module, param: knob.param } }],
          cables: free ? [...c.cables, { from: { module: BLOCK_IN, port: made }, to: { module: knob.module, port: input.id } }] : c.cables,
        }));
        port = made;
      }
      const at = port;
      level = {
        ...level,
        pages: level.pages.map((p) => ({ ...p, knobs: p.knobs.map((k) => (k && k.module === knob.module && k.param === knob.param ? { module: id, param: at } : k)) })),
      };
    }
  }
  // What the Block's tile lands on, being larger than what was there, moves aside.
  return { doc: ops.makeRoom(level, id), id };
}

/**
 * Put a Block's insides back where the Block is, as near as there is room, and join the
 * cables through its ports: what came in to an input goes to what the input went to, and
 * what an output came from to where it went. A knob page's knob on one of the Block's
 * knobs goes on the setting it showed. Returns the ids of what was in it.
 */
export function unpackBlock(doc: PatchDocument, id: ModuleId): { doc: PatchDocument; ids: ModuleId[] } {
  const block = doc.modules.find((m) => m.id === id && m.block);
  const content = block?.block;
  if (!block || !content) return { doc, ids: [] };
  const without: PatchDocument = {
    ...doc,
    modules: doc.modules.filter((m) => m !== block),
    cables: doc.cables.filter((c) => c.from.module !== id && c.to.module !== id),
  };
  const clip = { modules: content.modules, cables: content.cables.filter((c) => c.from.module !== BLOCK_IN && c.to.module !== BLOCK_OUT), groups: content.groups };
  const pasted = ops.pasteModules(without, clip, { x: block.x, y: block.y });
  const pastedModules = content.modules.filter((m) => defOf(m));
  if (pasted.ids.length === 0 && pastedModules.length > 0) return { doc, ids: [] };
  const renamed = new Map(pastedModules.map((m, i) => [m.id, pasted.ids[i]]));
  const ref = (r: PortRef): PortRef | null => {
    const to = renamed.get(r.module);
    return to ? { module: to, port: r.port } : null;
  };
  const joined: Cable[] = [];
  for (const cable of doc.cables) {
    if (cable.to.module === id) {
      for (const inner of content.cables.filter((c) => c.from.module === BLOCK_IN && c.from.port === cable.to.port)) {
        if (inner.to.module === BLOCK_OUT) {
          for (const after of doc.cables.filter((c) => c.from.module === id && c.from.port === inner.to.port)) joined.push({ from: cable.from, to: after.to });
        } else {
          const to = ref(inner.to);
          if (to) joined.push({ from: cable.from, to });
        }
      }
    } else if (cable.from.module === id) {
      const source = content.cables.find((c) => c.to.module === BLOCK_OUT && c.to.port === cable.from.port)?.from;
      const from = source && source.module !== BLOCK_IN ? ref(source) : null;
      if (from) joined.push({ from, to: cable.to });
    }
  }
  const pages = pasted.doc.pages.map((page) => ({
    ...page,
    knobs: page.knobs.map((knob) => {
      if (knob?.module !== id) return knob;
      const setting = content.inputs.find((p) => p.id === knob.param)?.knob;
      const module = setting && renamed.get(setting.module);
      return setting && module ? { module, param: setting.param } : null;
    }),
  }));
  return { doc: { ...pasted.doc, cables: [...pasted.doc.cables, ...joined], pages }, ids: pasted.ids };
}
