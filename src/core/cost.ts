import { analyze, containerChain, type Analysis } from "./compiler/analyze";
import { MAIN, VOICE } from "./model/area";
import { moduleName } from "./model/ops";
import type { ModuleId, PatchDocument } from "./model/types";
import { moduleDefs, SYNC_INPUT, VOICE_ABSTRACTION } from "./modules/registry";
import type { ModuleDef } from "./modules/types";
import measured from "./modules/costs.json";

/*
 * How much of the Organelle's CPU a patch takes. Every module runs all the time (voices are
 * never muted), so the cost is the sum of what each copy of each module costs: once outside
 * the voices, once per voice in them, and times the group's size in a unison group.
 *
 * What a module costs is measured, in two steps. `module_cost.rs` runs every module in real
 * Pd on the computer the editor is developed on, and writes `modules/costs.json`: each
 * module's cost as a part of a Saw's. The Organelle's own figures come from the CPU probe
 * (`pd-lib/cpu-probe`), run on an Organelle M with OS 3.2: what Pd used with nothing
 * running, and what a Saw, a Low-pass and a Reverb added per copy (1.39, 2.69 and 5.0 %).
 */

/** What the Organelle's Pd uses for itself and its host patch, with no module running: percent. */
export const ORGANELLE_BASE = 6.5;
/**
 * What one Saw costs on the Organelle, percent: the unit of `costs.json`. On the device a
 * Saw cost 1.39, a Low-pass 2.69 and a Reverb 5.0; measured here they cost 1, 1.93 and 3.96
 * Saws. 1.35 fits all three within 6 % (the geometric mean of what each says a Saw is).
 */
export const ORGANELLE_PER_SAW = 1.35;

/** From here the estimate shows amber: there is little room left. */
export const CPU_HIGH = 70;
/**
 * From here it shows red, and the patch gets a warning: it crackles on the Organelle. Pd
 * needs room besides its own work (the screen, the audio driver): Basic Synth with its saw
 * in a unison group played cleanly at 11 copies, estimated 80 %, and crackled now and then
 * at 12, estimated 86 %.
 */
export const CPU_OVER = 85;

/** The key `costs.json` has for what every voice runs besides its modules (`ge-voice`). */
export const VOICE_COST = "@voice";

/**
 * After a module's type, the key `costs.json` has for it while its Sync input has a cable and
 * it runs its `syncPd`. That is measured Band-limited: Plain costs less, and the estimate,
 * which a choice does not move, would rather be high than low.
 */
export const SYNCED_COST = ":sync";

/**
 * The key `costs.json` has for a module of `def` running `pd`: its type; after it `:sync`
 * (`SYNCED_COST`) for its `syncPd`, or, for one of its `variants` but the first, the chosen
 * option's name in lower case (`fx-reverb:hall`).
 */
export function costKey(def: ModuleDef, pd: string): string {
  if (pd === def.syncPd) return def.type + SYNCED_COST;
  const at = def.variants?.pd.indexOf(pd) ?? -1;
  if (at <= 0) return def.type;
  const options = def.params.find((p) => p.id === def.variants!.param)?.options ?? [];
  return `${def.type}:${(options[at] ?? String(at)).toLowerCase()}`;
}

const COSTS: Readonly<Record<string, number>> = measured.costs;

export interface CostPart {
  module: ModuleId;
  /** What the module is called: its own name, or its type's. */
  name: string;
  /** How many copies of it run. */
  copies: number;
  /** Percent of the Organelle's CPU, all its copies together. */
  percent: number;
}

export interface CpuEstimate {
  /** Percent of the Organelle's CPU, the base included. */
  percent: number;
  /** The modules, the costliest first. */
  parts: CostPart[];
}

/** How many copies of a module in `container` run: in the voices once per voice, in a group times its size. */
function copiesIn(analysis: Analysis, container: string): number {
  return containerChain(analysis.groups, container).reduce((copies, key) => {
    if (key === VOICE) return copies * analysis.copies;
    if (key === MAIN) return copies;
    return copies * (analysis.groups.find((g) => g.group.id === key)?.group.size ?? 1);
  }, 1);
}

/** The patch's cost on the Organelle, from its analysis. A module with no measured cost counts as nothing. */
export function estimateFromAnalysis(analysis: Analysis): CpuEstimate {
  // A right channel's copy (stereo) is counted with its original, as a second copy of it, and
  // what a Block holds with the Block, as one part (its copies being those of its busiest).
  const byModule = new Map<ModuleId, CostPart>();
  const copiesOf = new Map<ModuleId, number>();
  for (const { instance, def, container, pd } of analysis.modules) {
    const copies = copiesIn(analysis, container);
    const cost = COSTS[costKey(def, pd)] ?? COSTS[def.type];
    const id = instance.origin?.id ?? instance.as ?? instance.id;
    const part = byModule.get(id) ?? { module: id, name: instance.origin?.name ?? moduleName(instance, def), copies: 0, percent: 0 };
    // A module and its stereo copy add up their copies; a Block's modules run side by side.
    const own = (copiesOf.get(instance.as ?? instance.id) ?? 0) + copies;
    copiesOf.set(instance.as ?? instance.id, own);
    byModule.set(id, {
      ...part,
      copies: instance.origin ? Math.max(part.copies, own) : part.copies + copies,
      percent: part.percent + copies * (cost ?? 0) * ORGANELLE_PER_SAW,
    });
  }
  const parts = [...byModule.values()].sort((a, b) => b.percent - a.percent);
  const voices = analysis.copies * (COSTS[VOICE_COST] ?? 0) * ORGANELLE_PER_SAW;
  return { percent: ORGANELLE_BASE + voices + parts.reduce((sum, part) => sum + part.percent, 0), parts };
}

export function estimateCpu(doc: PatchDocument): CpuEstimate {
  return estimateFromAnalysis(analyze(doc));
}

/**
 * What `module_cost.rs` measures, for every module: its abstraction, what feeds each of its
 * inlets (left to right, as the compiler would leave them unpatched), and its creation
 * arguments after its id. A test keeps it in `tests/cost/modules.json`.
 *
 * An inlet is `main` (a signal is fed: an `osc~`), `control` (notes: nothing), `mod` (0),
 * or a number (a `[sig~]` of it: what an unpatched setting input rests at).
 */
export interface CostBenchModule {
  type: string;
  pd: string;
  inlets: (string | number)[];
  args: string;
}

export function costBenchPlan(): CostBenchModule[] {
  const bench = (def: (typeof moduleDefs)[number], pd: string): CostBenchModule => {
    const synced = pd === def.syncPd;
    const voice = (def.voiceInlets ?? []).map(() => "main" as const);
    function feedOf(port: (typeof def.inputs)[number]): string | number {
      if (port.kind === "notes") return "control";
      if (port.unpatched !== undefined) return port.unpatched;
      if (port.id === "mod" || port.id === "pwm") return "mod";
      // Synced, an oscillator restarts at every rise of the signal fed; unsynced, nothing comes.
      if (port.id === SYNC_INPUT) return synced ? "main" : "mod";
      return "main";
    }
    // A stereo input is two inlets, fed alike.
    const inputs = def.inputs.flatMap((port) => Array<string | number>(port.stereo ? 2 : 1).fill(feedOf(port)));
    // The values built in (a sample slot), then a Scope's number and voice.
    const built = def.params.filter((p) => p.argument).map((p) => String(p.default));
    const tap = def.tap ? ["0", "-1"] : [];
    return { type: costKey(def, pd), pd, inlets: [...voice, ...inputs], args: [...built, ...tap].join(" ") };
  };
  // A comment has nothing to run, and a Block runs what it holds.
  // Each abstraction a module may run: synced, or each of its variants. A loopback module's
  // second box only reads a line, so its first is what it costs.
  const modules = moduleDefs
    .filter((def) => !def.comment && !def.block)
    .flatMap((def) => [def.pd, ...(def.syncPd ? [def.syncPd] : []), ...(def.variants?.pd.slice(1) ?? [])].map((pd) => bench(def, pd)));
  return [...modules, { type: VOICE_COST, pd: VOICE_ABSTRACTION, inlets: ["control"], args: "" }];
}
