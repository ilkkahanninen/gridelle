import { containerOf, groupsOf, VOICE_NOTES } from "../model/area";
import { blockAt, type BlockPath } from "../model/block";
import { moduleName, removeModules } from "../model/ops";
import {
  BLOCK_IN,
  BLOCK_OUT,
  DOCUMENT_VERSION,
  type BlockContent,
  type Cable,
  type KnobAssignment,
  type ModuleId,
  type ModuleInstance,
  type PatchDocument,
  type PortRef,
  type UnisonGroup,
} from "../model/types";
import { defOf } from "../modules/block";

/*
 * Blocks are flattened before the patch is built: each is replaced by what it holds, so that
 * nothing after this (stereo, analysis, Pd) knows there were any.
 *
 * - An inner module or group of the Block `ge7` gets the id `ge7z3` (`ge7` and its own `ge3`
 *   without the `ge`): new ids are `ge` and digits, so nothing else is called that.
 * - It runs in the Block's container, said outright (`ModuleInstance.container`,
 *   `UnisonGroup.parent`), since its cells are the Block's own.
 * - A cable into a Block's input goes on to what that input is cabled to inside; what is
 *   cabled to an output inside goes on to what the output is cabled to outside. An input with
 *   no cable outside leaves what it is cabled to inside unpatched, so that rests at its own
 *   value or follows the voice, as it would.
 * - A knob page's knob on a Block's knob is on the inner setting the knob shows, and the
 *   Organelle's screen calls it by the Block's name and the port's (`KnobAssignment.label`).
 * - Its name is the Block's and its own (`Fat Filter: Low-pass`), for what is said of it, and
 *   it knows the outermost Block it was in (`ModuleInstance.origin`), which the CPU
 *   estimate counts it in and diagnostics name.
 *
 * Inside a Block, as outside, comments are left out and bypassed modules taken out.
 */

/** A Block's insides with no Blocks left in them, and where its knobs are now. */
interface Flat {
  /** Each in a group of the insides (`container`) or in the insides themselves (none). */
  modules: ModuleInstance[];
  /** Shelf cables still name `BLOCK_IN` and `BLOCK_OUT`. */
  cables: Cable[];
  /** Each in the insides themselves (no `parent`), or in a group it should not be in. */
  groups: UnisonGroup[];
  /** By port id: the setting the port's knob shows, among `modules`. */
  knobs: Map<string, KnobAssignment>;
  frame: { x: number; y: number };
}

/** The level a Block is in: the patch's modules, cables and groups, or another Block's. */
interface Level {
  modules: ModuleInstance[];
  cables: Cable[];
  groups: UnisonGroup[];
}

/** The patch with every Block replaced by what it holds. The patch itself when it has none. */
export function flattenBlocks(doc: PatchDocument): PatchDocument {
  if (!doc.modules.some((m) => m.block)) return doc;
  let level: Level = { modules: doc.modules, cables: doc.cables, groups: [...groupsOf(doc)] };
  let pages = doc.pages;
  for (const block of doc.modules) {
    if (!block.block) continue;
    // One across an edge stays as it is, for the compiler to say so.
    const at = containerOf(doc, block);
    if (at === null) continue;
    const name = block.name ?? "Block";
    const flat = flatten(block.block);
    level = splice(level, block, flat, at, { id: block.id, name });
    pages = pages.map((page) => {
      const knobs = page.knobs.map((knob) => {
        if (knob?.module !== block.id) return knob;
        const inner = flat.knobs.get(knob.param);
        const port = block.block!.inputs.find((p) => p.id === knob.param);
        // A knob there is not, the compiler speaks of; one whose setting is bypassed is not
        // on the Organelle, as a bypassed module's are not.
        if (!port) return knob;
        return inner ? { module: renamed(block.id, inner.module), param: inner.param, label: { module: name, setting: port.label } } : null;
      });
      return knobs.some((k, i) => k !== page.knobs[i]) ? { ...page, knobs } : page;
    });
  }
  return { ...doc, modules: level.modules, cables: level.cables, groups: level.groups, pages };
}

/** An inner id as it is in the patch: the Block's id, `z`, and the inner id without its `ge`. */
const renamed = (block: ModuleId, id: ModuleId) => `${block}z${id.startsWith("ge") ? id.slice(2) : id}`;

/** The id a module of the Block at `path` has in the flattened patch (`ge7z3`, `ge7z5z1`). */
export const flatId = (path: BlockPath, id: ModuleId): ModuleId => path.reduceRight((inner, block) => renamed(block, inner), id);

/**
 * What a cable from `ref`, on the level `path` leads to, really comes from in the flattened
 * patch: through a Block's output to what feeds it inside, through an input of the Block
 * open (the shelf of its frame, `VOICE_NOTES.module` in its document) to what feeds it
 * outside. `null` when nothing does, or for a shelf of the voices or a group.
 */
export function flatSource(doc: PatchDocument, path: BlockPath, ref: PortRef): PortRef | null {
  if (path.length > 0 && (ref.module === VOICE_NOTES.module || ref.module === BLOCK_IN)) {
    const parent = path.slice(0, -1);
    const block = path[path.length - 1];
    const cables = parent.length > 0 ? (blockAt(doc, parent)?.block?.cables ?? []) : doc.cables;
    const feed = cables.find((c) => c.to.module === block && c.to.port === ref.port);
    return feed ? flatSource(doc, parent, feed.from) : null;
  }
  const modules = path.length > 0 ? (blockAt(doc, path)?.block?.modules ?? []) : doc.modules;
  const module = modules.find((m) => m.id === ref.module);
  if (!module) return null;
  if (module.block) {
    const inner = module.block.cables.find((c) => c.to.module === BLOCK_OUT && c.to.port === ref.port);
    return inner ? flatSource(doc, [...path, module.id], inner.from) : null;
  }
  return { module: flatId(path, ref.module), port: ref.port };
}

/** A Block's insides as a patch, for the patch's own operations. */
const asDocument = (content: BlockContent, modules = content.modules, cables = content.cables): PatchDocument => ({
  version: DOCUMENT_VERSION,
  name: "",
  voices: 1,
  voiceArea: content.frame,
  modules,
  cables,
  ...(content.groups ? { groups: content.groups } : {}),
  pages: [],
});

/** A Block's insides without comments and bypassed modules, and with no Blocks left in them. */
function flatten(content: BlockContent): Flat {
  const shown = content.modules.filter((m) => !defOf(m)?.comment);
  const bypassed = new Set(shown.filter((m) => m.bypassed).map((m) => m.id));
  const played = bypassed.size === 0 ? asDocument(content, shown) : removeModules(asDocument(content, shown), bypassed);
  // In a group of the insides, or in the insides themselves.
  const groupIds = new Set(groupsOf(played).map((g) => g.id));
  const within = (m: ModuleInstance) => {
    const at = containerOf(played, m);
    return at !== null && groupIds.has(at) ? at : undefined;
  };
  let level: Level = {
    modules: played.modules.map((m) => {
      const at = within(m);
      return at === undefined || m.block ? m : { ...m, container: at };
    }),
    cables: played.cables,
    groups: [...groupsOf(played)],
  };
  const flats = new Map<ModuleId, Flat>();
  for (const block of played.modules) {
    if (!block.block) continue;
    const flat = flatten(block.block);
    flats.set(block.id, flat);
    level = splice(level, block, flat, within(block));
  }
  const knobs = new Map<string, KnobAssignment>();
  for (const port of content.inputs) {
    if (!port.knob) continue;
    const inner = flats.get(port.knob.module);
    const through = inner?.knobs.get(port.knob.param);
    if (inner && through) knobs.set(port.id, { module: renamed(port.knob.module, through.module), param: through.param });
    else if (!inner && played.modules.some((m) => m.id === port.knob!.module)) knobs.set(port.id, port.knob);
  }
  return { ...level, knobs, frame: content.frame };
}

/**
 * The level with `block` replaced by its flattened insides. `at` is the container they go
 * in: on the patch, the Block's; inside another Block, a group there or (none) the insides
 * themselves. `origin` is given on the patch.
 */
function splice(level: Level, block: ModuleInstance, flat: Flat, at: string | undefined, origin?: { id: ModuleId; name: string }): Level {
  const name = (m: ModuleInstance) => `${block.name ?? "Block"}: ${moduleName(m, defOf(m)!)}`;
  const id = (inner: ModuleId) => renamed(block.id, inner);
  const ref = (r: PortRef): PortRef => ({ ...r, module: id(r.module) });
  const modules = flat.modules.map((m): ModuleInstance => {
    const { container: inner, ...rest } = m;
    const container = inner !== undefined ? id(inner) : at;
    return {
      ...rest,
      id: id(m.id),
      name: name(m),
      // Where the Block is, for a readable Pd file.
      x: block.x + m.x - flat.frame.x,
      y: block.y + m.y - flat.frame.y,
      ...(container !== undefined ? { container } : {}),
      ...(origin ? { origin } : {}),
    };
  });
  const groups = flat.groups.map((g): UnisonGroup => {
    const { parent: inner, ...rest } = g;
    const parent = inner ?? at;
    return { ...rest, id: id(g.id), ...(parent !== undefined ? { parent } : {}) };
  });

  // Through the shelves: what each input is cabled to inside, and what feeds each output.
  const into = (port: string) => flat.cables.filter((c) => c.from.module === BLOCK_IN && c.from.port === port);
  const outOf = (port: string) => flat.cables.find((c) => c.to.module === BLOCK_OUT && c.to.port === port)?.from;
  const from = (port: string) => level.cables.filter((c) => c.from.module === block.id && c.from.port === port);
  const cables: Cable[] = flat.cables.filter((c) => c.from.module !== BLOCK_IN && c.to.module !== BLOCK_OUT).map((c) => ({ ...c, from: ref(c.from), to: ref(c.to) }));
  for (const cable of level.cables) {
    const intoBlock = cable.to.module === block.id;
    const fromBlock = cable.from.module === block.id;
    if (intoBlock && fromBlock) continue;
    if (intoBlock) {
      for (const inner of into(cable.to.port)) {
        // Straight through to an output: on to what that is cabled to outside.
        if (inner.to.module === BLOCK_OUT) for (const after of from(inner.to.port)) cables.push({ from: cable.from, to: after.to });
        else cables.push({ from: cable.from, to: ref(inner.to) });
      }
    } else if (fromBlock) {
      const source = outOf(cable.from.port);
      if (source && source.module !== BLOCK_IN) cables.push({ from: ref(source), to: cable.to });
    } else {
      cables.push(cable);
    }
  }
  return {
    modules: [...level.modules.filter((m) => m !== block), ...modules],
    cables,
    groups: [...level.groups, ...groups],
  };
}
