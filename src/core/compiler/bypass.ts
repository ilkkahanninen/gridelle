import { passesWhenBypassed, removeModules } from "../model/ops";
import type { PatchDocument } from "../model/types";

/**
 * The document the patch is built from: the bypassed modules taken out
 * (`ModuleInstance.bypassed`). As when a module is deleted, a chain stays patched through
 * one that lets its signal through (`passesWhenBypassed`); the cables of one that does not,
 * and its settings on knobs, go with it. Its tile stays where it is.
 */
export function withoutBypassed(doc: PatchDocument): PatchDocument {
  const bypassed = new Set(doc.modules.filter((m) => m.bypassed).map((m) => m.id));
  return bypassed.size === 0 ? doc : removeModules(doc, bypassed, passesWhenBypassed);
}
