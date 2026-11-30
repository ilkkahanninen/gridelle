import { DOCUMENT_VERSION, type Cable, type PatchDocument } from "./types";

/** The modules that had a `right` port of their own before version 4, and on which side. */
const RIGHT_OUTPUTS = new Set(["audio-in", "sample-grains", "fx-reverb", "fx-chorus", "fx-room", "fx-hall", "limiter"]);
const RIGHT_INPUTS = new Set(["audio-out", "limiter"]);

/**
 * A patch read from a file, brought up to the current version.
 *
 * Version 3 to 4: stereo modules no longer have a port for each channel. Audio Out's
 * `left` is its `in`, which takes both channels, and every cable on a `right` port goes: the
 * cable on the left one carries both now. The patch is stereo, as every patch is unless it
 * says otherwise, so a reverb cabled into both sides of Audio Out sounds as it did.
 *
 * Version 4 as first written said `stereo: true` of a stereo patch and nothing of a mono
 * one; stereo is the default now, and that field is dropped.
 */
export function migrate(doc: PatchDocument): PatchDocument {
  if ((doc.version as number) >= DOCUMENT_VERSION) {
    if (!("stereo" in doc)) return doc;
    const { stereo: _, ...rest } = doc as PatchDocument & { stereo?: unknown };
    return rest;
  }
  const types = new Map(doc.modules.map((m) => [m.id, m.type]));
  const cables: Cable[] = [];
  for (const cable of doc.cables) {
    const from = types.get(cable.from.module);
    const to = types.get(cable.to.module);
    if ((from && RIGHT_OUTPUTS.has(from) && cable.from.port === "right") || (to && RIGHT_INPUTS.has(to) && cable.to.port === "right")) {
      continue;
    }
    cables.push(to === "audio-out" && cable.to.port === "left" ? { ...cable, to: { ...cable.to, port: "in" } } : cable);
  }
  return { ...doc, version: DOCUMENT_VERSION, cables };
}
