import { removeModules } from "../model/ops";
import type { PatchDocument } from "../model/types";
import { getModuleDef } from "../modules/registry";

/**
 * The document the patch is built from. Comments are not in it (`ModuleDef.comment`): they
 * have no ports, so nothing is cabled to them. Nor are bypassed modules
 * (`ModuleInstance.bypassed`), which are taken out as if they were deleted: a chain stays
 * patched through one that passes its signal on (`ops.passesThrough`); the cables of one
 * that does not, and its settings on knobs, go with it. Their tiles stay where they are.
 */
export function builtDocument(doc: PatchDocument): PatchDocument {
  const notes = doc.modules.some((m) => getModuleDef(m.type)?.comment);
  const played = notes ? { ...doc, modules: doc.modules.filter((m) => !getModuleDef(m.type)?.comment) } : doc;
  const bypassed = new Set(played.modules.filter((m) => m.bypassed).map((m) => m.id));
  return bypassed.size === 0 ? played : removeModules(played, bypassed);
}
