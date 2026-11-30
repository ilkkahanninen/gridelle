import type { BlockContent, ModuleInstance } from "../model/types";
import { getModuleDef } from "./registry";
import type { ModuleDef, ParamDef, PortDef } from "./types";

/*
 * A Block's definition, made from what it holds (`ModuleInstance.block`): a row for each
 * port, the inputs on the left and the outputs on the right, and beside an input the inner
 * setting it shows as a knob. Everything that asks what a module is asks `defOf`, which
 * gives this for a Block and the registry's definition for any other module.
 */

/** A Block that holds nothing yet: what the module browser puts down. */
export function emptyBlock(): BlockContent {
  return { inputs: [], outputs: [], modules: [], cables: [], frame: { x: 0, y: 0, width: 10, height: 6 } };
}

const NO_BLOCK = emptyBlock();

/** The definition of a module: a Block's own, from what it holds, or its type's. */
export function defOf(module: Pick<ModuleInstance, "type" | "block" | "name">): ModuleDef | undefined {
  const def = getModuleDef(module.type);
  return def?.block ? blockDef(module) : def;
}

/** Whether a module is a Block that holds a unison group, at any depth: it cannot go into a group. */
export function holdsGroups(module: Pick<ModuleInstance, "block">): boolean {
  const content = module.block;
  return !!content && ((content.groups?.length ?? 0) > 0 || content.modules.some(holdsGroups));
}

/** The inner setting a Block's knob shows: its module and definition, at any depth. */
export function knobSetting(content: BlockContent, module: string, param: string): ParamDef | undefined {
  const inner = content.modules.find((m) => m.id === module);
  return inner ? defOf(inner)?.params.find((p) => p.id === param) : undefined;
}

// One definition per content and name, so components that compare them stay still.
const made = new WeakMap<BlockContent, Map<string, ModuleDef>>();

export function blockDef(module: Pick<ModuleInstance, "block" | "name">): ModuleDef {
  const content = module.block ?? NO_BLOCK;
  const name = module.name ?? "Block";
  let byName = made.get(content);
  if (!byName) made.set(content, (byName = new Map()));
  let def = byName.get(name);
  if (!def) {
    def = makeDef(content, name);
    byName.set(name, def);
  }
  return def;
}

function makeDef(content: BlockContent, name: string): ModuleDef {
  const base = getModuleDef("block")!;
  const params: ParamDef[] = [];
  const inputs = content.inputs.map((port): PortDef => {
    const setting = port.knob && knobSetting(content, port.knob.module, port.knob.param);
    // The knob is the inner one under the port's name; a setting that has gone gives none.
    if (setting) {
      const { short: _, ...rest } = setting;
      params.push({ ...rest, id: port.id, label: port.label });
    }
    return { id: port.id, label: port.label, hint: port.hint, ...(port.kind ? { kind: port.kind } : {}), ...(setting ? { param: port.id } : {}) };
  });
  const outputs = content.outputs.map((port): PortDef => ({ id: port.id, label: port.label, hint: port.hint, ...(port.kind ? { kind: port.kind } : {}) }));
  // A row for each port, two to a cell under a half-cell header.
  const rows = Math.max(inputs.length, outputs.length, 1);
  const inside = content.modules.map((m) => defOf(m)).filter((d): d is ModuleDef => !!d);
  return {
    ...base,
    name,
    height: Math.ceil((rows + 1) / 2),
    inputs,
    outputs,
    params,
    // What its insides need, it needs: to run once for the whole patch, or the Aux button.
    ...(inside.some((d) => d.place === "outside") ? { place: "outside" as const } : {}),
    ...(inside.some((d) => d.aux) ? { aux: true } : {}),
  };
}
