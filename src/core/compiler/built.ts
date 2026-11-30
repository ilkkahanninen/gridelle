import { removeModules } from "../model/ops";
import type { PatchDocument } from "../model/types";
import { getModuleDef } from "../modules/registry";
import { flattenBlocks } from "./blocks";
import { expandStereo } from "./stereo";

/**
 * The document as it plays, before its stereo is spelt out. Comments are not in it
 * (`ModuleDef.comment`): they have no ports, so nothing is cabled to them. Nor are bypassed
 * modules (`ModuleInstance.bypassed`), which are taken out as if they were deleted: a chain
 * stays patched through one that passes its signal on (`ops.passesThrough`); the cables of
 * one that does not, and its settings on knobs, go with it. Their tiles stay where they are.
 * The editor asks this one where stereo flows (`stereoFlow`), to draw its cables.
 */
export function playedDocument(doc: PatchDocument): PatchDocument {
  const notes = doc.modules.some((m) => getModuleDef(m.type)?.comment);
  const played = notes ? { ...doc, modules: doc.modules.filter((m) => !getModuleDef(m.type)?.comment) } : doc;
  const bypassed = new Set(played.modules.filter((m) => m.bypassed).map((m) => m.id));
  return bypassed.size === 0 ? played : removeModules(played, bypassed);
}

/**
 * The document the patch is built from: the one that plays, with every Block replaced by
 * what it holds (`flattenBlocks`), and then its stereo spelt out (`expandStereo`): a copy of
 * each module that runs twice, every cable by channel.
 */
export function builtDocument(doc: PatchDocument): PatchDocument {
  return expandStereo(flattenBlocks(playedDocument(doc)));
}
