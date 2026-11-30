import { useEffect, useState } from "react";
import { groupsOf, placement } from "../../core/model/area";
import * as ops from "../../core/model/ops";
import {
  MAX_MODULE_NAME,
  MAX_UNISON,
  MAX_VOICES,
  MIN_UNISON,
  MIN_VOICES,
  SAMPLE_PARAM,
  sampleLetter,
  voicingOf,
  type ModuleInstance,
  type NotePriority,
  type UnisonGroup,
  type Voicing,
} from "../../core/model/types";
import { MAX_COMMENT } from "../../core/model/comment";
import { MODULE_DOCS } from "../../core/modules/docs";
import { getModuleDef, SYNC_INPUT, SYNC_MODE_PARAM } from "../../core/modules/registry";
import { wavetableGroups } from "../../core/wavetables/banks";
import { visibleDef } from "../../core/modules/shape";
import type { ModuleDef, ParamDef } from "../../core/modules/types";
import { usePreview } from "../../state/preview";
import { useEditor } from "../../state/store";
import { describeSample } from "../samples/SamplesPane";
import { precordText } from "../precordText";
import "./Inspector.css";


/** A setting that is one of a few named options. */
function ChoiceRow({ module, param }: { module: ModuleInstance; param: ParamDef }) {
  const id = `param-${module.id}-${param.id}`;
  const value = ops.paramValue(module, param.id);
  // The Sample choice offers the samples the patch has (they are made in the Samples pane)
  // that the module can use, and says what each holds: a Wavetable oscillator reads a
  // wavetable or a sound file, the sample modules a sound file or a tape. The one the
  // module is on is offered whatever it holds.
  const isSample = param.id === SAMPLE_PARAM;
  const scans = isSample && getModuleDef(module.type)?.sample === "wavetable";
  const samples = useEditor((s) => (isSample ? s.doc.samples : undefined));
  const usable = (i: number) => {
    const kind = samples?.[i]?.kind;
    return kind === "file" || kind === (scans ? "wavetable" : "tape");
  };
  const offered = (i: number) => !isSample || i === value || usable(i);
  const text = (option: string, i: number) => (isSample ? `${sampleLetter(i)}: ${describeSample(samples?.[i] ?? null)}` : option);
  // For a Wavetable oscillator the list goes on with every wavetable the editor has:
  // choosing one puts it in a slot of the patch (`ops.setWavetable`) and the module on that.
  const BANK = "bank:";
  const choose = (chosen: string) =>
    useEditor
      .getState()
      .apply((doc) =>
        chosen.startsWith(BANK) ? ops.setWavetable(doc, module.id, chosen.slice(BANK.length)) : ops.setParam(doc, module.id, param.id, Number(chosen)),
      );
  const slots = param.options!.map(
    (option, i) =>
      offered(i) && (
        <option key={option} value={i}>
          {text(option, i)}
        </option>
      ),
  );
  return (
    <div className="inspector-param inspector-choice">
      <label htmlFor={id}>{param.label}</label>
      <select id={id} value={value} onChange={(e) => choose(e.target.value)}>
        {scans ? <optgroup label="In this patch">{slots}</optgroup> : slots}
        {scans &&
          wavetableGroups().map(({ group, banks }) => (
            <optgroup key={group} label={group}>
              {banks.map((bank) => (
                <option key={bank.id} value={BANK + bank.id}>
                  {bank.name}
                </option>
              ))}
            </optgroup>
          ))}
      </select>
    </div>
  );
}

/**
 * A number typed in, not turned on a knob (`ParamDef.entry`): the Constant's Value. What is
 * typed is kept as it is while it is not yet a number ("-", "0."), and set when it is; the
 * field follows the value when it changes otherwise (an undo).
 */
function EntryRow({ module, param }: { module: ModuleInstance; param: ParamDef }) {
  const id = `param-${module.id}-${param.id}`;
  const value = ops.paramValue(module, param.id);
  const [text, setText] = useState(String(value));
  useEffect(() => setText((shown) => (Number(shown) === value ? shown : String(value))), [value]);
  return (
    <div className="inspector-param inspector-entry">
      <label htmlFor={id}>{param.label}</label>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const typed = Number(e.target.value.replace(",", "."));
          if (e.target.value.trim() !== "" && Number.isFinite(typed)) {
            useEditor.getState().apply((doc) => ops.setParam(doc, module.id, param.id, typed), `param:${module.id}:${param.id}`);
          }
        }}
        // Leaving it shows what was set: within the range, and a number.
        onBlur={() => setText(String(ops.paramValue(useEditor.getState().doc.modules.find((m) => m.id === module.id) ?? module, param.id)))}
      />
    </div>
  );
}

/**
 * What the module does, and what it has besides the knobs on its tile: its choices, and
 * whether its inputs follow the played note while nothing is patched into them.
 */
function ModuleInspector({ module, def }: { module: ModuleInstance; def: ModuleDef }) {
  const cables = useEditor((s) => s.doc.cables);
  const inVoices = useEditor((s) => placement(s.doc, module) === "inside");
  const precordPorts = def.inputs.filter((p) => p.precord);
  // The sync choice does something only while a cable restarts the oscillator.
  const synced = cables.some((c) => c.to.module === module.id && c.to.port === SYNC_INPUT);
  const choices = def.params.filter((param) => param.options && (param.id !== SYNC_MODE_PARAM || synced));
  const entries = def.params.filter((param) => param.entry);
  return (
    <>
      <header className={`inspector-title category-${def.category}`}>
        <span className="inspector-swatch" />
        {/* The module's name: its type's until it is given one of its own. */}
        <input
          className="heading-field inspector-name"
          type="text"
          aria-label="Module name"
          value={module.name ?? ""}
          placeholder={def.name}
          maxLength={MAX_MODULE_NAME}
          spellCheck={false}
          onChange={(e) =>
            useEditor.getState().apply((doc) => ops.renameModule(doc, module.id, e.target.value), `module-name:${module.id}`)
          }
        />
        {module.name?.trim() && <span className="inspector-type">{def.name}</span>}
        <button
          type="button"
          className={`inspector-bypass${module.bypassed ? " inspector-bypass-on" : ""}`}
          aria-pressed={!!module.bypassed}
          title={module.bypassed ? "Bypassed: not in the patch (⌘B)" : "Bypass: take out of the patch (⌘B)"}
          onClick={() => useEditor.getState().apply((doc) => ops.toggleBypass(doc, new Set([module.id])))}
        >
          Bypass
        </button>
      </header>

      {MODULE_DOCS[def.type] && (
        <section className="inspector-doc">
          <p>{MODULE_DOCS[def.type]}</p>
        </section>
      )}

      {entries.length > 0 && (
        <section>
          {entries.map((param) => (
            <EntryRow key={param.id} module={module} param={param} />
          ))}
        </section>
      )}

      {choices.length > 0 && (
        <section>
          {choices.map((param) => (
            <ChoiceRow key={param.id} module={module} param={param} />
          ))}
        </section>
      )}

      {precordPorts.length > 0 && (
        <section>
          {precordPorts.map((port) => {
            const cabled = cables.some((c) => c.to.module === module.id && c.to.port === port.id);
            return (
              <label key={port.id} className="inspector-check">
                <input
                  type="checkbox"
                  disabled={cabled}
                  checked={!cabled && (module.precords?.[port.id] ?? true)}
                  onChange={(e) =>
                    useEditor.getState().apply((doc) => ops.setPrecord(doc, module.id, port.id, e.target.checked))
                  }
                />
                <span>
                  {port.label} follows {precordText(port.precord!, inVoices)}
                </span>
              </label>
            );
          })}
        </section>
      )}

    </>
  );
}

const PRIORITIES: [NotePriority, string][] = [
  ["last", "Last pressed"],
  ["low", "Lowest"],
  ["high", "Highest"],
];

/** How the voices play notes: poly or mono, and for mono which key and legato. */
function VoiceSettings() {
  const voices = useEditor((s) => s.doc.voices);
  const voicing = useEditor((s) => voicingOf(s.doc));
  const apply = useEditor((s) => s.apply);
  const set = (change: Partial<Voicing>, coalesce?: string) => apply((doc) => ops.setVoicing(doc, change), coalesce);
  const mono = voicing.mode === "mono";
  const whole = (text: string) => Math.round(Number(text));
  return (
    <section>
      <h3>Voices</h3>
      <div className="inspector-param inspector-choice">
        <label htmlFor="voice-mode">Mode</label>
        <select id="voice-mode" value={voicing.mode} onChange={(e) => set({ mode: e.target.value as Voicing["mode"] })}>
          <option value="poly">Poly</option>
          <option value="mono">Mono</option>
        </select>
      </div>
      {!mono && (
        <label className="inspector-field">
          <span>Voices</span>
          <input
            type="number"
            min={MIN_VOICES}
            max={MAX_VOICES}
            value={voices}
            onChange={(e) => apply((doc) => ops.setVoices(doc, whole(e.target.value)))}
          />
        </label>
      )}
      {mono && (
        <>
          <div className="inspector-param inspector-choice">
            <label htmlFor="voice-priority">Priority</label>
            <select id="voice-priority" value={voicing.priority} onChange={(e) => set({ priority: e.target.value as NotePriority })}>
              {PRIORITIES.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </div>
          <label className="inspector-check" title="A key played while another is held changes the pitch without starting the note again">
            <input type="checkbox" checked={voicing.legato} onChange={(e) => set({ legato: e.target.checked })} />
            <span>Legato</span>
          </label>
        </>
      )}
    </section>
  );
}

/**
 * Mono or stereo, for the whole patch. In stereo what a stereo output reaches runs twice,
 * left and right; in mono a stereo output gives its left.
 */
function ChannelSettings() {
  const stereo = useEditor((s) => !!s.doc.stereo);
  const apply = useEditor((s) => s.apply);
  return (
    <section>
      <h3>Output</h3>
      <div
        className="inspector-param inspector-choice"
        title="Stereo: what a Reverb, Chorus, Room, Hall, Grains or Audio In feeds runs twice, left and right. Mono: only their left goes on."
      >
        <label htmlFor="patch-channels">Channels</label>
        <select id="patch-channels" value={stereo ? "stereo" : "mono"} onChange={(e) => apply((doc) => ops.setStereo(doc, e.target.value === "stereo"))}>
          <option value="mono">Mono</option>
          <option value="stereo">Stereo</option>
        </select>
      </div>
    </section>
  );
}

/** A unison group: what it does, and how many copies it runs. */
function GroupInspector({ group }: { group: UnisonGroup }) {
  const apply = useEditor((s) => s.apply);
  return (
    <>
      <header className="inspector-title category-groups">
        <span className="inspector-swatch" />
        <h2>Unison group</h2>
      </header>
      <section className="inspector-doc">
        <p>Runs what is in it several times side by side and adds up the copies.</p>
      </section>
      <section>
        <label className="inspector-field">
          <span>Copies</span>
          <input
            type="number"
            min={MIN_UNISON}
            max={MAX_UNISON}
            value={group.size}
            onChange={(e) => apply((doc) => ops.setGroupSize(doc, group.id, Math.round(Number(e.target.value))))}
          />
        </label>
      </section>
    </>
  );
}

function PatchInspector() {
  const name = useEditor((s) => s.doc.name);
  const diagnostics = usePreview((s) => s.diagnostics);
  const apply = useEditor((s) => s.apply);
  return (
    <>
      <header className="inspector-title">
        {/* The patch's name, to type over like a module's. */}
        <input
          className="heading-field inspector-name inspector-name-patch"
          type="text"
          aria-label="Patch name"
          value={name}
          placeholder="Untitled"
          maxLength={40}
          spellCheck={false}
          onChange={(e) => apply((doc) => ({ ...doc, name: e.target.value }), "patch-name")}
        />
      </header>
      <VoiceSettings />
      <ChannelSettings />

      {diagnostics.length > 0 && (
        <section>
          <h3>Problems</h3>
          <ul className="inspector-problems">
            {diagnostics.map((d, i) => (
              <li key={i} className={`problem-${d.severity}`}>
                {d.message}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** A comment: its text, the same as on its tile. */
function CommentInspector({ module }: { module: ModuleInstance }) {
  return (
    <>
      <header className="inspector-title category-utility">
        <span className="inspector-swatch" />
        <h2>Comment</h2>
      </header>
      <section>
        <textarea
          className="inspector-comment"
          aria-label="Comment"
          value={module.text ?? ""}
          maxLength={MAX_COMMENT}
          rows={5}
          spellCheck={false}
          onChange={(e) => useEditor.getState().apply((doc) => ops.setCommentText(doc, module.id, e.target.value), `comment:${module.id}`)}
        />
      </section>
    </>
  );
}

export function Inspector() {
  const selection = useEditor((s) => s.selection);
  const modules = useEditor((s) => s.doc.modules);
  const cables = useEditor((s) => s.doc.cables);
  const groups = useEditor((s) => groupsOf(s.doc));
  const selectedGroups = groups.filter((g) => selection.has(g.id));
  const selected = modules.filter((m) => selection.has(m.id));
  const single = selected.length === 1 && selectedGroups.length === 0 ? selected[0] : null;
  const group = selectedGroups.length === 1 && selected.length === 0 ? selectedGroups[0] : null;
  // A mixer shows the settings of the inputs it currently has.
  const def = single ? visibleDef({ cables }, single) : undefined;

  return (
    <aside className="inspector" aria-label="Settings">
      {single && def?.comment ? (
        <CommentInspector module={single} />
      ) : single && def ? (
        <ModuleInspector module={single} def={def} />
      ) : group ? (
        <GroupInspector group={group} />
      ) : selected.length + selectedGroups.length > 1 ? (
        <header className="inspector-title">
          <h2>
            {selected.length + selectedGroups.length} {selectedGroups.length > 0 ? "modules and groups" : "modules"} selected
          </h2>
        </header>
      ) : (
        <PatchInspector />
      )}
    </aside>
  );
}
