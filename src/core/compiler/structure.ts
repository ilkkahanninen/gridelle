import { isStereo } from "../model/types";
import { containerOf, groupParent, groupsOf, placement } from "../model/area";
import { DOCUMENT_VERSION, notesAtOnce, transposition, voicingOf, type BlockContent, type BlockPort, type ModuleInstance, type PatchDocument } from "../model/types";
import { defOf } from "../modules/block";
import { getModuleDef } from "../modules/registry";
import type { ModuleDef } from "../modules/types";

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
/**
 * What of a Block's insides is in the patch: as for the patch, all but values and positions,
 * and its ports (whose names the Organelle's screen shows for a knob on a page).
 */
function blockStructure(content: BlockContent): unknown {
  const inside: PatchDocument = {
    version: DOCUMENT_VERSION,
    name: "",
    voices: 1,
    voiceArea: content.frame,
    modules: content.modules,
    cables: content.cables,
    ...(content.groups ? { groups: content.groups } : {}),
    pages: [],
  };
  const port = (p: BlockPort) => [p.id, p.label, p.knob ? [p.knob.module, p.knob.param] : null];
  return [
    content.inputs.map(port),
    content.outputs.map(port),
    groupsOf(inside).map((g) => [g.id, g.size]),
    content.modules
      .filter((m) => !getModuleDef(m.type)?.comment)
      .map((m) => [
        m.id,
        m.type,
        containerOf(inside, m),
        m.bypassed ? 1 : 0,
        builtInto(defOf(m), m),
        Object.entries(m.precords ?? {})
          .filter(([, enabled]) => !enabled)
          .map(([p]) => p)
          .sort(),
        m.block ? blockStructure(m.block) : null,
      ]),
    content.cables.map((c) => [c.from.module, c.from.port, c.to.module, c.to.port]),
  ];
}

/**
 * The settings that are built into the patch instead of sent to it: the creation arguments,
 * and the choice that picks a module's abstraction (`ModuleDef.variants`).
 */
function builtInto(def: ModuleDef | undefined, m: ModuleInstance): number[] {
  return (def?.params ?? []).filter((p) => p.argument || p.id === def?.variants?.param).map((p) => m.params[p.id] ?? p.default);
}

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
    // What the notes are transposed by, which is built into the patch; changing it reloads,
    // so that no key is held across it with nowhere for its note-off to go.
    transposition(doc),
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
      builtInto(getModuleDef(m.type), m),
      Object.entries(m.precords ?? {})
        .filter(([, enabled]) => !enabled)
        .map(([port]) => port)
        .sort(),
      m.block ? blockStructure(m.block) : null,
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
