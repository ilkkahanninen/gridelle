import type { ModuleDef, PortDef } from "./types";

/**
 * Where a module's ports are among its abstraction's inlets and outlets. A stereo port
 * (`PortDef.stereo`) takes two, left then right; the inlets for the voice's signals
 * (`ModuleDef.voiceInlets`) come before the inputs'.
 */

/** In a cable's port id, the right channel of a stereo port (`out@R`); only in the document the compiler builds from. */
export const RIGHT = "@R";

/** How many inlets or outlets a port takes. */
export const width = (port: PortDef) => (port.stereo ? 2 : 1);

/** A port id as a cable names it: the port, and whether the right channel of it. */
export function channelOf(id: string): { id: string; right: boolean } {
  return id.endsWith(RIGHT) ? { id: id.slice(0, -RIGHT.length), right: true } : { id, right: false };
}

/** The input a cable's port id names, and its inlet; `null` for none, or the right of a port that is not stereo. */
export function inletOf(def: ModuleDef, portId: string): { port: PortDef; inlet: number } | null {
  const { id, right } = channelOf(portId);
  let inlet = def.voiceInlets?.length ?? 0;
  for (const port of def.inputs) {
    if (port.id === id) return right && !port.stereo ? null : { port, inlet: inlet + (right ? 1 : 0) };
    inlet += width(port);
  }
  return null;
}

/** The output a cable's port id names, and its outlet. */
export function outletOf(def: ModuleDef, portId: string): { port: PortDef; outlet: number } | null {
  const { id, right } = channelOf(portId);
  let outlet = 0;
  for (const port of def.outputs) {
    if (port.id === id) return right && !port.stereo ? null : { port, outlet: outlet + (right ? 1 : 0) };
    outlet += width(port);
  }
  return null;
}

/** The first inlet of an input, by its place among the inputs. */
export function inletAt(def: ModuleDef, index: number): number {
  let inlet = def.voiceInlets?.length ?? 0;
  for (let i = 0; i < index; i++) inlet += width(def.inputs[i]);
  return inlet;
}
