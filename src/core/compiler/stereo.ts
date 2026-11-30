import { isStereo, type Cable, type ModuleId, type ModuleInstance, type PatchDocument, type PortRef } from "../model/types";
import { RIGHT } from "../modules/ports";
import { getModuleDef } from "../modules/registry";
import type { ModuleDef, PortDef } from "../modules/types";

/*
 * Stereo where it flows. In a stereo patch (all but those `PatchDocument.mono`) a cable carries either
 * one channel or two: two from a stereo output (`PortDef.stereo`: a reverb's, Audio In's),
 * or from any output of a module that two reach. Such a module runs twice, a copy for the
 * right channel beside it; a module that two never reach stays one, whatever is behind it.
 *
 * The compiler sees this as an ordinary document (`expandStereo`): the copies are modules
 * of their own, in the same place and so in the same container, which share their
 * original's receivers (`ModuleInstance.as`), and every cable is split by channel, a right
 * channel's port named with `@R`. So containers, crossings, constants, pre-cords and the
 * CPU estimate all count the copies with no more said.
 */

/** Whether an input passes a module's signal on, so that two channels there make the module run twice. */
function carries(port: PortDef): boolean {
  if (port.kind === "notes" || port.stereo) return false;
  // Audio, or a signal with no setting of its own (an operator's A and B). A setting's input,
  // a gate, a pitch: one channel, mixed down.
  return port.hint === "audio" || (port.hint === "mod" && !port.param);
}

/**
 * Whether a module can run twice for stereo: it gives a signal, has no stereo port of its
 * own, and is not one of a kind (`ModuleDef.mono`). One that sends notes never does (an
 * Arpeggiator following a Clock): twice, it would play every note twice.
 */
function doubles(def: ModuleDef): boolean {
  const ports = [...def.inputs, ...def.outputs];
  return !def.mono && !def.comment && def.outputs.length > 0 && !ports.some((port) => port.stereo || port.kind === "notes");
}

export interface StereoFlow {
  /** The modules that run twice. */
  doubled: ReadonlySet<ModuleId>;
  /** Whether what a cable carries is two channels. */
  carriesStereo(cable: Cable): boolean;
}

/** Where stereo flows in a document: nowhere in a mono patch. */
export function stereoFlow(doc: Pick<PatchDocument, "mono" | "modules" | "cables">): StereoFlow {
  const stereo = isStereo(doc);
  const defs = new Map<ModuleId, ModuleDef>();
  for (const m of doc.modules) {
    const def = getModuleDef(m.type);
    if (def) defs.set(m.id, def);
  }
  const doubled = new Set<ModuleId>();
  const fromStereo = (ref: PortRef) => {
    const def = defs.get(ref.module);
    return !!def && (doubled.has(ref.module) || !!def.outputs.find((p) => p.id === ref.port)?.stereo);
  };
  if (stereo) {
    // Until nothing more runs twice; a loop in a file cannot keep it going for ever.
    for (let round = 0, grew = true; grew && round <= doc.modules.length; round++) {
      grew = false;
      for (const cable of doc.cables) {
        const def = defs.get(cable.to.module);
        if (!def || doubled.has(cable.to.module) || !doubles(def)) continue;
        const port = def.inputs.find((p) => p.id === cable.to.port);
        if (port && carries(port) && fromStereo(cable.from)) {
          doubled.add(cable.to.module);
          grew = true;
        }
      }
    }
  }
  return { doubled, carriesStereo: (cable) => stereo && fromStereo(cable.from) };
}

/**
 * The document with its stereo spelt out for the compiler: a copy of each module that runs
 * twice, and every cable by channel. In a mono patch a stereo output gives its left; in
 * either, a stereo input gets a mono signal on both channels, and an input with one gets
 * two mixed down (`Cable.mix`, halved where it arrives).
 */
export function expandStereo(doc: PatchDocument): PatchDocument {
  const flow = stereoFlow(doc);
  const ids = new Set(doc.modules.map((m) => m.id));
  const copyOf = new Map<ModuleId, ModuleId>();
  const copies: ModuleInstance[] = [];
  for (const m of doc.modules) {
    if (!flow.doubled.has(m.id)) continue;
    let id = `${m.id}r`;
    while (ids.has(id)) id += "r";
    ids.add(id);
    copyOf.set(m.id, id);
    copies.push({ ...m, id, as: m.id });
  }

  // Normalled inputs take their partner's cable before the channels are worked out, so that a
  // mono input normalled from a stereo one (the Compressor's Sidechain) gets it mixed down.
  const cables = [...doc.cables];
  for (const m of doc.modules) {
    for (const [from, to] of getModuleDef(m.type)?.normalled ?? []) {
      const feed = cables.find((c) => c.to.module === m.id && c.to.port === from);
      if (feed && !cables.some((c) => c.to.module === m.id && c.to.port === to)) cables.push({ from: feed.from, to: { module: m.id, port: to } });
    }
  }

  const out: Cable[] = [];
  for (const cable of cables) {
    const source = getModuleDef(doc.modules.find((m) => m.id === cable.from.module)?.type ?? "");
    const target = getModuleDef(doc.modules.find((m) => m.id === cable.to.module)?.type ?? "");
    // The channels that come: [left, right], or one.
    const right = copyOf.get(cable.from.module);
    const stereoPort = !!source?.outputs.find((p) => p.id === cable.from.port)?.stereo;
    const channels: PortRef[] = right
      ? [cable.from, { module: right, port: cable.from.port }]
      : stereoPort && isStereo(doc)
        ? [cable.from, { module: cable.from.module, port: cable.from.port + RIGHT }]
        : [cable.from];
    // Where they go.
    const copy = copyOf.get(cable.to.module);
    const input = target?.inputs.find((p) => p.id === cable.to.port);
    if (copy) {
      const [left, other = left] = channels;
      out.push({ from: left, to: cable.to }, { from: other, to: { module: copy, port: cable.to.port } });
    } else if (input?.stereo) {
      const [left, other = left] = channels;
      out.push({ from: left, to: cable.to }, { from: other, to: { module: cable.to.module, port: cable.to.port + RIGHT } });
    } else if (channels.length === 2) {
      for (const from of channels) out.push({ from, to: cable.to, mix: true });
    } else {
      out.push(cable);
    }
  }
  return { ...doc, modules: [...doc.modules, ...copies], cables: out };
}
