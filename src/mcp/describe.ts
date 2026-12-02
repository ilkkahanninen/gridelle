import { estimateCpu } from "../core/cost";
import { containerOf, groupParent, groupsOf, MAIN, tileArea, VOICE } from "../core/model/area";
import { pageAt, pageInUse, paramValue, sampleAt } from "../core/model/ops";
import { MAX_PAGES, SAMPLE_SLOTS, isStereo, sampleLetter, transposeOf, transposition, voicingOf, type ModuleInstance, type PatchDocument, type PortRef } from "../core/model/types";
import { defOf } from "../core/modules/block";
import { BROWSER_ORDER, CATEGORY_NAMES } from "../core/modules/categories";
import { MODULE_DOCS } from "../core/modules/docs";
import { getModuleDef, moduleDefs, UNISON_SHELF, VOICE_SHELF } from "../core/modules/registry";
import { searchModules } from "../core/modules/search";
import type { Category, ModuleDef, ParamDef, PortDef } from "../core/modules/types";
import { WAVETABLE_BANKS } from "../core/wavetables/banks";
import { ToolError, type Session } from "./session";

/*
 * What the tools answer with: the modules there are, and the open patch, in the words the
 * edit operations take. A port is written `<module>.<port>`, and a container is `voices`,
 * `outside` or a unison group's id.
 */

/** The names the tools use for where a module runs. */
export const VOICES = "voices";
export const OUTSIDE = "outside";

export const containerName = (key: string | null): string => (key === MAIN ? OUTSIDE : key === VOICE ? VOICES : (key ?? "on a border"));

export const portText = (ref: PortRef): string => `${ref.module}.${ref.port}`;

const docLine = (def: ModuleDef): string => MODULE_DOCS[def.type] ?? (def.comment ? "A note on the grid, kept with the patch." : "");

function categoryOf(text: string): Category {
  const wanted = text.trim().toLowerCase();
  const found = (Object.keys(CATEGORY_NAMES) as Category[]).find((id) => id === wanted || CATEGORY_NAMES[id].toLowerCase() === wanted);
  if (!found) throw new ToolError(`There is no category ${JSON.stringify(text)}. The categories are: ${Object.values(CATEGORY_NAMES).join(", ")}.`);
  return found;
}

/** The modules there are, a line each, by category in the browser's order, or what a search finds. */
export function catalog(query?: string, category?: string): string {
  const line = (def: ModuleDef) => `  ${def.type}: ${def.name}. ${docLine(def)}${def.place === "outside" ? " (Runs once: outside the voices only.)" : ""}`;
  if (query?.trim()) {
    const found = searchModules(query).filter((def) => !category || def.category === categoryOf(category));
    return found.length > 0 ? `Best match first:\n${found.map(line).join("\n")}` : `Nothing matches ${JSON.stringify(query)}. Leave the query out to see every module.`;
  }
  const order = (def: ModuleDef) => (BROWSER_ORDER.indexOf(def.type) + 1 || BROWSER_ORDER.length + 1);
  const only = category ? categoryOf(category) : null;
  return (Object.keys(CATEGORY_NAMES) as Category[])
    .filter((id) => !only || id === only)
    .map((id) => {
      const defs = moduleDefs.filter((def) => def.category === id).sort((a, b) => order(a) - order(b));
      return `${CATEGORY_NAMES[id]}\n${defs.map(line).join("\n")}`;
    })
    .join("\n\n");
}

function describeInput(port: PortDef) {
  return {
    id: port.id,
    label: port.label,
    carries: port.kind ?? port.hint,
    ...(port.stereo ? { stereo: true } : {}),
    ...(port.param && !port.modulates ? { multipliesSetting: port.param } : {}),
    ...(port.modulates ? { addsTo: port.modulates, ...(port.param ? { amountSetting: port.param } : {}) } : {}),
    ...(port.precord ? { followsNote: port.precord } : {}),
    ...(port.unpatched !== undefined ? { restsAt: port.unpatched } : {}),
  };
}

const describeOutput = (port: PortDef) => ({ id: port.id, label: port.label, carries: port.kind ?? port.hint, ...(port.stereo ? { stereo: true } : {}) });

/** Whether a setting can go on an Organelle knob: one with a knob on its tile. */
export const takesKnob = (param: ParamDef): boolean => !param.options && !param.entry;

function describeSetting(param: ParamDef, def?: ModuleDef) {
  if (param.options) return { id: param.id, label: param.label, options: param.options, default: param.options[param.default] };
  // A setting that only some options of a choice use: which ("onlyWith": { algorithm: ["Room", "Hall"] }).
  const choice = param.onlyWhen && def?.params.find((p) => p.id === param.onlyWhen!.param);
  const onlyWith = choice ? { onlyWith: { [choice.id]: param.onlyWhen!.values.map((v) => choice.options?.[v] ?? v) } } : {};
  return {
    id: param.id,
    label: param.label,
    min: param.min,
    max: param.max,
    default: param.default,
    ...(param.unit ? { unit: param.unit } : {}),
    ...(param.step ? { step: param.step } : {}),
    ...(param.curve === "exp" ? { curve: "exp" } : {}),
    ...(takesKnob(param) ? {} : { organelleKnob: false }),
    ...onlyWith,
  };
}

/**
 * JSON with a line for each entry and, where an entry is a list of things, a line for each
 * of them: read by a model, which pays for every line break of the usual indenting.
 */
function compact(value: Record<string, unknown>): string {
  const entries = Object.entries(value).map(([key, entry]) => {
    const things = Array.isArray(entry) && entry.length > 0 && entry.every((item) => typeof item === "object" && item !== null);
    return ` ${JSON.stringify(key)}: ${things ? `[\n${(entry as unknown[]).map((item) => `  ${JSON.stringify(item)}`).join(",\n")}\n ]` : JSON.stringify(entry)}`;
  });
  return `{\n${entries.join(",\n")}\n}`;
}

export function describeDef(def: ModuleDef) {
  return {
    type: def.type,
    name: def.name,
    category: CATEGORY_NAMES[def.category],
    does: docLine(def),
    size: [def.width, def.height],
    ...(def.place === "outside" ? { runs: "once, outside the voices and the unison groups only" } : {}),
    inputs: def.inputs.map(describeInput),
    outputs: def.outputs.map(describeOutput),
    settings: def.params.map((param) => describeSetting(param, def)),
  };
}

/** What `describe_modules` answers: each type in full, and what a container's shelf gives. */
export function describeTypes(types: string[]): string {
  const described = types.map((type) => {
    const def = getModuleDef(type);
    if (def) return describeDef(def);
    const near = searchModules(type).slice(0, 3).map((d) => d.type);
    throw new ToolError(`There is no module type ${JSON.stringify(type)}.${near.length > 0 ? ` Did you mean ${near.join(", ")}?` : ""} See list_modules.`);
  });
  return `[${described.map(compact).join(",\n")}]`;
}

export function wavetables(query?: string): string {
  const wanted = query?.trim().toLowerCase();
  const banks = WAVETABLE_BANKS.filter((bank) => !wanted || `${bank.id} ${bank.name} ${bank.group}`.toLowerCase().includes(wanted));
  if (banks.length === 0) return `No wavetable matches ${JSON.stringify(query)}.`;
  const groups = [...new Set(banks.map((bank) => bank.group))];
  return groups.map((group) => `${group}\n${banks.filter((b) => b.group === group).map((b) => `  ${b.id}: ${b.name}, ${b.frames} frames`).join("\n")}`).join("\n\n");
}

/** A module's settings that are not at their defaults: a choice by its option's name, the rest as numbers in the setting's unit. */
function changedSettings(module: ModuleInstance, def: ModuleDef): Record<string, number | string> {
  const changed: Record<string, number | string> = {};
  for (const param of def.params) {
    const value = paramValue(module, param.id);
    // A Block's knobs are its inner settings: all of them are worth seeing.
    if (value === param.default && !module.block) continue;
    changed[param.id] = param.options ? (param.options[value] ?? value) : value;
  }
  return changed;
}

function describeModule(doc: PatchDocument, module: ModuleInstance) {
  const def = defOf(module);
  if (!def) return { id: module.id, type: module.type, problem: "This editor has no such module type." };
  const tile = tileArea(doc, module);
  const settings = changedSettings(module, def);
  const off = Object.entries(module.precords ?? {}).filter(([, on]) => !on).map(([port]) => port);
  return {
    id: module.id,
    type: module.type,
    ...(module.name ? { name: module.name } : {}),
    in: containerName(containerOf(doc, module)),
    at: [module.x, module.y],
    ...(tile ? { size: [tile.width, tile.height] } : {}),
    ...(module.bypassed ? { bypassed: true } : {}),
    ...(Object.keys(settings).length > 0 ? { settings } : {}),
    ...(off.length > 0 ? { notFollowingNote: off } : {}),
    ...(module.text ? { text: module.text } : {}),
    // A Block's ports are its own, so they are said here and not by describe_modules.
    ...(module.block
      ? {
          block: {
            inputs: def.inputs.map(describeInput),
            outputs: def.outputs.map(describeOutput),
            holds: module.block.modules.map((inner) => inner.name ?? defOf(inner)?.name ?? inner.type),
          },
        }
      : {}),
  };
}

function describeSample(doc: PatchDocument, slot: number): string | null {
  const sample = sampleAt(doc, slot);
  if (!sample) return null;
  if (sample.kind === "tape") return `a blank tape of ${sample.seconds} s`;
  if (sample.kind === "wavetable") return `the wavetable ${sample.bank}`;
  return `the sound file ${sample.path}`;
}

/** The problems the compiler finds, and what the patch costs on the Organelle. */
export function health(session: Session) {
  const cpu = estimateCpu(session.doc);
  return {
    problems: session.compiled().diagnostics.map((d) => ({ severity: d.severity, code: d.code, message: d.message, ...(d.module ? { module: d.module } : {}) })),
    cpuPercent: Math.round(cpu.percent),
    costliest: cpu.parts.slice(0, 5).map((part) => `${part.name} (${part.module}${part.copies > 1 ? `, ${part.copies} copies` : ""}): ${part.percent.toFixed(1)} %`),
  };
}

/** `health` in a few lines, for the end of an answer. */
export function healthText(session: Session): string {
  const { problems, cpuPercent, costliest } = health(session);
  const lines = problems.length > 0 ? problems.map((p) => `${p.severity}: ${p.message}`) : ["No problems."];
  return [...lines, `Organelle CPU: about ${cpuPercent} %${costliest[0] ? `, most of it ${costliest[0]}` : ""}.`].join("\n");
}

/** The open patch, whole. */
export function describePatch(session: Session): string {
  const doc = session.doc;
  const voicing = voicingOf(doc);
  const pages = Array.from({ length: MAX_PAGES }, (_, index) => ({ index, page: pageAt(doc, index) })).filter(({ page }) => page.name !== "" || pageInUse(page));
  const samples = Array.from({ length: SAMPLE_SLOTS }, (_, slot) => [sampleLetter(slot), describeSample(doc, slot)] as const).filter(([, holds]) => holds);
  return compact({
      name: doc.name,
      file: session.file ?? "not saved yet",
      unsavedChanges: session.unsaved,
      voices: voicing.mode === "mono" ? { mode: "mono", priority: voicing.priority, legato: voicing.legato } : { mode: "poly", count: doc.voices },
      channels: isStereo(doc) ? "stereo" : "mono",
      // What every note is transposed by, when it is.
      ...(transposition(doc) !== 0 ? { transpose: transposeOf(doc) } : {}),
      voiceArea: { ...doc.voiceArea, shelfOutputs: VOICE_SHELF.map((p) => `${VOICES}.${p.id}`), notesInput: `${VOICES}.notes` },
      groups: groupsOf(doc).map((group) => ({
        id: group.id,
        copies: group.size,
        in: containerName(groupParent(doc, group)),
        area: group.area,
        shelfOutputs: UNISON_SHELF.map((p) => `${group.id}.${p.id}`),
      })),
      modules: doc.modules.map((module) => describeModule(doc, module)),
      cables: doc.cables.map((cable) => `${portText(cable.from)} -> ${portText(cable.to)}`),
      knobPages: pages.map(({ index, page }) => ({
        page: index + 1,
        ...(page.name ? { name: page.name } : {}),
        knobs: page.knobs.map((knob) => (knob ? portText({ module: knob.module, port: knob.param }) : null)),
      })),
      ...(samples.length > 0 ? { samples: Object.fromEntries(samples) } : {}),
      ...health(session),
  });
}
