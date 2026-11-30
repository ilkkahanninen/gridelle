import { isStereo } from "../model/types";
import { containerOf, groupParent, groupsOf, placement } from "../model/area";
import { notesAtOnce, voicingOf, type PatchDocument } from "../model/types";
import { getModuleDef } from "../modules/registry";

/**
 * A string that changes exactly when the compiled patch's structure changes:
 * which modules exist, how they are cabled, how many voices there are and how they play
 * notes, which modules
 * run in the voices, and what the knob pages control. Parameter values, tile positions and the patch name
 * are left out, because a running patch can take new values without being reloaded.
 * The exceptions are the values that are built into the patch (`ParamDef.argument`),
 * and the samples, which are loaded when it starts. A module's own name counts only
 * while the patch shows it.
 */
export function structureKey(doc: PatchDocument): string {
  // A module's own name is in the patch where one of its settings is on a knob: the
  // Organelle's screen names it. Elsewhere a name changes nothing that is exported.
  const onKnobs = new Set(doc.pages.flatMap((page) => page.knobs.flatMap((knob) => (knob ? [knob.module] : []))));
  // How the voices play notes.
  const { mode, priority, legato } = voicingOf(doc);
  return JSON.stringify([
    notesAtOnce(doc),
    // Mono or stereo: which modules run twice, and how each cable is wired.
    isStereo(doc),
    [mode, mode === "mono" ? [priority, legato] : null],
    // The unison groups: their sizes, and whether they are in the voices.
    groupsOf(doc).map((g) => [g.id, g.size, groupParent(doc, g)]),
    // A comment is not in the patch: neither its text nor where it is.
    doc.modules.filter((m) => !getModuleDef(m.type)?.comment).map((m) => [
      m.id,
      m.type,
      // Positions are left out, but not which container a module is in.
      placement(doc, m),
      containerOf(doc, m),
      onKnobs.has(m.id) ? (m.name?.trim() ?? "") : "",
      m.bypassed ? 1 : 0,
      (getModuleDef(m.type)?.params ?? []).filter((p) => p.argument).map((p) => m.params[p.id] ?? p.default),
      Object.entries(m.precords ?? {})
        .filter(([, enabled]) => !enabled)
        .map(([port]) => port)
        .sort(),
    ]),
    doc.cables.map((c) => [c.from.module, c.from.port, c.to.module, c.to.port]),
    // The pages that are exported: those with a knob in use, each under its name or its number.
    doc.pages.flatMap((page, index) =>
      page.knobs.some(Boolean) ? [[page.name || index, page.knobs.map((k) => (k ? [k.module, k.param] : null))]] : [],
    ),
    (doc.samples ?? []).map((s) =>
      s ? (s.kind === "file" ? [s.path, s.frames, s.sampleRate, s.cycle ?? 0] : s.kind === "tape" ? [s.seconds] : ["bank", s.bank]) : null,
    ),
  ]);
}
