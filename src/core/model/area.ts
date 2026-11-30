import { UNISON_SHELF, VOICE_SHELF } from "../modules/registry";
import { visibleDef } from "../modules/shape";
import type { ModuleDef, PortDef } from "../modules/types";
import { BLOCK_OUT, type Area, type BlockPort, type ModuleInstance, type PatchDocument, type PortRef, type UnisonGroup } from "./types";

/*
 * The voice area. A patch runs in two places: once for all of it, and once in every voice.
 * Which one a module runs in is where its tile lies: inside the voice area, it is copied
 * into every voice; outside, it runs once. So a patch reads from left to right as what
 * comes before the voices (an arpeggiator, an LFO they share), the voices, and what comes
 * after them (master effects, the output). A cable that crosses the edge inward gives every
 * voice the same signal; one that crosses it outward adds the voices up.
 */

/**
 * The voice area's own input, on the left of its header: the notes the voices are given,
 * one to each voice. Unpatched it gets the keyboard's; a cable from a note output (an
 * arpeggiator's) gives it those instead. `voices` is no module id, so it cannot clash.
 */
export const VOICE_NOTES: PortRef = { module: "voices", port: "notes" };

export const isVoiceNotes = (ref: PortRef) => ref.module === VOICE_NOTES.module && ref.port === VOICE_NOTES.port;

/**
 * The voice area's border: a ring of whole cells round its inside, where no tile goes, so
 * that inside and outside never touch. Its top row is the header.
 */
export const AREA_BORDER = 1;
/** Rows at the top of the voice area that are its header: the top of its border. */
export const AREA_HEADER = AREA_BORDER;

/** Where a module's tile lies: in the voice area, outside it, or across its edge. */
export type Placement = "inside" | "outside" | "across";

export const overlaps = (a: Area, b: Area) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export const contains = (outer: Area, inner: Area) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

/** The part of the voice area that tiles can lie in: all of it but its border. */
export const interior = (area: Area): Area => ({
  x: area.x + AREA_BORDER,
  y: area.y + AREA_BORDER,
  width: area.width - 2 * AREA_BORDER,
  height: area.height - 2 * AREA_BORDER,
});

/** The cells a module's tile covers, at the size it shows (a mixer grows with its cables). */
export function tileArea(doc: Pick<PatchDocument, "cables">, module: ModuleInstance, at: { x: number; y: number } = module): Area | null {
  const def = visibleDef(doc, module);
  return def ? { x: at.x, y: at.y, width: def.width, height: def.height } : null;
}

/** Where a tile of these cells would lie: `across` is on the border. */
export function placementOf(area: Area, tile: Area): Placement {
  if (contains(interior(area), tile)) return "inside";
  return overlaps(area, tile) ? "across" : "outside";
}

/**
 * Where a module's tile lies; `null` for a module of a type that does not exist. One whose
 * container is said outright (`ModuleInstance.container`, from a Block) is where that is.
 */
export function placement(doc: Pick<PatchDocument, "cables" | "voiceArea" | "groups">, module: ModuleInstance): Placement | null {
  if (module.container !== undefined) {
    const group = groupsOf(doc).find((g) => g.id === module.container);
    const at = group ? groupParent(doc, group) : module.container;
    return at === VOICE ? "inside" : "outside";
  }
  const tile = tileArea(doc, module);
  return tile && placementOf(doc.voiceArea, tile);
}

/*
 * Containers. Besides the voice area a patch can have unison groups (`UnisonGroup`), each
 * an area whose modules run several times side by side. A group lies wholly inside the
 * voice area or wholly outside it, and never in another group, so the containers form a
 * tree: the patch, the voice area in it, and groups in either. A module is in the innermost
 * one whose inside holds its tile.
 */

/** A container: the patch itself (`MAIN`), the voice area (`VOICE`), or a group by its id. */
export type ContainerKey = string;
export const MAIN: ContainerKey = "main";
export const VOICE: ContainerKey = "voice";

/** No groups: one array, so that a selector that reads a patch's groups gets the same one each time. */
const NO_GROUPS: readonly UnisonGroup[] = Object.freeze([]);

export const groupsOf = (doc: Pick<PatchDocument, "groups">): readonly UnisonGroup[] => doc.groups ?? NO_GROUPS;

/** An area that has no cells holds nothing (a test's empty voice area). */
const hasCells = (area: Area) => area.width > 0 && area.height > 0;

/**
 * The container a tile of these cells would be in, or `null` when it lies on the border of
 * the voice area or of a group. `skip` leaves a group out, as when it is the one moving.
 */
export function containerAt(doc: Pick<PatchDocument, "voiceArea" | "groups">, tile: Area, skip?: string): ContainerKey | null {
  for (const group of groupsOf(doc)) {
    // A group that came out of a Block is where its Block was, not where its cells are.
    if (group.id === skip || group.parent !== undefined) continue;
    const where = placementOf(group.area, tile);
    if (where === "inside") return group.id;
    if (where === "across") return null;
  }
  if (!hasCells(doc.voiceArea)) return MAIN;
  const where = placementOf(doc.voiceArea, tile);
  return where === "inside" ? VOICE : where === "outside" ? MAIN : null;
}

/** The container a module is in; `null` on a border, or for a module of a type that does not exist. */
export function containerOf(doc: Pick<PatchDocument, "cables" | "voiceArea" | "groups">, module: ModuleInstance): ContainerKey | null {
  if (module.container !== undefined) return module.container;
  const tile = tileArea(doc, module);
  return tile && containerAt(doc, tile);
}

/**
 * The outputs on a container's shelf, by the `module` a cable from one names: the voice
 * area's (`VOICE_NOTES.module`, "voices") or a unison group's (its id). `null` for anything else.
 * In a Block's document the voice area is the Block's frame, and its shelf holds the Block's
 * inputs (`PatchDocument.blockView`).
 */
/**
 * Whether a module may be in a container (`null` being across an edge): one that runs once
 * is outside the voices and the groups, and a Block that holds a group is not in a group.
 * In a Block's frame everything is in the frame, and one that runs once may be there too,
 * the Block being where it runs.
 */
export function mayBeIn(doc: Pick<PatchDocument, "blockView" | "groups">, module: { def: Pick<ModuleDef, "place">; groups: boolean }, at: ContainerKey | null): boolean {
  if (at === null) return false;
  const inGroup = groupsOf(doc).some((g) => g.id === at);
  if (inGroup && (module.groups || module.def.place === "outside")) return false;
  if (doc.blockView) return at !== MAIN;
  return at === MAIN || module.def.place !== "outside";
}

export function shelfPorts(doc: Pick<PatchDocument, "groups" | "blockView">, module: string): readonly PortDef[] | null {
  if (module === VOICE_NOTES.module) return doc.blockView ? shelfDefs(doc.blockView.inputs) : VOICE_SHELF;
  return groupsOf(doc).some((g) => g.id === module) ? UNISON_SHELF : null;
}

/** A Block's ports as the definitions of a shelf's ports, one array per array of ports. */
const asPorts = new WeakMap<readonly BlockPort[], PortDef[]>();
function shelfDefs(ports: readonly BlockPort[]): PortDef[] {
  let defs = asPorts.get(ports);
  if (!defs) {
    defs = ports.map((p) => ({ id: p.id, label: p.label, hint: p.hint, ...(p.kind ? { kind: p.kind } : {}) }));
    asPorts.set(ports, defs);
  }
  return defs;
}

/** The inputs on the right shelf of a Block's frame: its outputs (`BLOCK_OUT`). `null` anywhere else. */
export function outputShelfPorts(doc: Pick<PatchDocument, "blockView">, module: string): readonly PortDef[] | null {
  return doc.blockView && module === BLOCK_OUT ? shelfDefs(doc.blockView.outputs) : null;
}

/** Where a group is: in the voice area or out of it; `null` across its edge. */
export function groupParent(doc: Pick<PatchDocument, "voiceArea">, group: Pick<UnisonGroup, "area" | "parent">): ContainerKey | null {
  if (group.parent !== undefined) return group.parent;
  if (!hasCells(doc.voiceArea)) return MAIN;
  const where = placementOf(doc.voiceArea, group.area);
  return where === "inside" ? VOICE : where === "outside" ? MAIN : null;
}
