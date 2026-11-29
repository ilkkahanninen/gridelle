import { removeModules } from "../model/ops";
import type { PatchDocument } from "../model/types";

/**
 * The document the patch is built from: the bypassed modules taken out
 * (`ModuleInstance.bypassed`), as if they were deleted: a chain stays patched through one
 * that passes its signal on (`ops.passesThrough`); the cables of one that does not, and its
 * settings on knobs, go with it. Its tile stays where it is.
 */
export function withoutBypassed(doc: PatchDocument): PatchDocument {
  const bypassed = new Set(doc.modules.filter((m) => m.bypassed).map((m) => m.id));
  return bypassed.size === 0 ? doc : removeModules(doc, bypassed);
}
