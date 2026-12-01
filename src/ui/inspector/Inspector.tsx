import { defOf } from "../../core/modules/block";
import { useEffect, useState } from "react";
import { groupsOf, placement } from "../../core/model/area";
import * as ops from "../../core/model/ops";
import {
  MAX_MODULE_NAME,
  MAX_TRANSPOSE_OCTAVES,
  MAX_TRANSPOSE_SEMITONES,
  MAX_UNISON,
  MAX_VOICES,
  MIN_UNISON,
  MIN_VOICES,
  SAMPLE_PARAM,
  sampleLetter,
  transposeOf,
  voicingOf,
  type ModuleInstance,
  type NotePriority,
  type PatchDocument,
  type UnisonGroup,
  type Voicing,
} from "../../core/model/types";
import { MAX_COMMENT } from "../../core/model/comment";
import { MODULE_DOCS } from "../../core/modules/docs";
import { SYNC_INPUT, SYNC_MODE_PARAM } from "../../core/modules/registry";
import { wavetableGroups } from "../../core/wavetables/banks";
import { Select } from "../controls/Select";
import type { MenuItem, MenuOption } from "../controls/menuModel";
import { visibleDef } from "../../core/modules/shape";
import type { ModuleDef, ParamDef } from "../../core/modules/types";
import { usePreview } from "../../state/preview";
import { blockAt, knobFor, moveBlockPort, renameBlockPort, setBlockKnob } from "../../core/model/block";
import { openBlock } from "../../state/blocks";
import { saveToLibrary } from "../../state/library";
import { useEditor, useView, viewOf } from "../../state/store";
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
  const scans = isSample && defOf(module)?.sample === "wavetable";
  const samples = useEditor((s) => (isSample ? s.doc.samples : undefined));
  const usable = (i: number) => {
    const kind = samples?.[i]?.kind;
    return kind === "file" || kind === (scans ? "wavetable" : "tape");
  };
  const offered = (i: number) => !isSample || i === value || usable(i);
  const text = (option: string, i: number) => (isSample ? `${sampleLetter(i)}: ${describeSample(samples?.[i] ?? null)}` : option);
  // For a Wavetable oscillator the list goes on with every wavetable the editor has, a
  // group a submenu: choosing one puts it in a slot of the patch (`ops.setWavetable`, the
  // module's own when no other uses it) and the module on that.
  const BANK = "bank:";
  const choose = (chosen: string) =>
    useEditor
      .getState()
      .applyView((doc) =>
        chosen.startsWith(BANK) ? ops.setWavetable(doc, module.id, chosen.slice(BANK.length)) : ops.setParam(doc, module.id, param.id, Number(chosen)),
      );
  const slots: MenuOption[] = (param.order ?? param.options!.map((_, i) => i))
    .filter(offered)
    .map((i) => ({ value: String(i), label: text(param.options![i], i) }));
  const groups = scans ? wavetableGroups() : [];
  const items: MenuItem[] = scans
    ? [
        { heading: "In this patch" },
        ...slots,
        { heading: "Wavetables" },
        ...groups.map(({ group, banks }) => ({ label: group, options: banks.map((bank) => ({ value: BANK + bank.id, label: bank.name })) })),
      ]
    : slots;
  // A Wavetable oscillator's arrows go through every sound once: the sound files of the
  // patch it can read, then every wavetable, from the one its slot holds.
  const held = scans ? samples?.[value] : undefined;
  const order = scans
    ? [...slots.filter((o) => samples?.[Number(o.value)]?.kind === "file").map((o) => o.value), ...groups.flatMap(({ banks }) => banks.map((bank) => BANK + bank.id))]
    : undefined;
  return (
    <div className="inspector-param inspector-choice">
      <label htmlFor={id}>{param.label}</label>
      <Select
        id={id}
        value={String(value)}
        items={items}
        onChange={choose}
        order={order}
        from={held?.kind === "wavetable" ? BANK + held.bank : undefined}
      />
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
            useEditor.getState().applyView((doc) => ops.setParam(doc, module.id, param.id, typed), `param:${module.id}:${param.id}`);
          }
        }}
        // Leaving it shows what was set: within the range, and a number.
        onBlur={() => setText(String(ops.paramValue(viewOf(useEditor.getState()).modules.find((m) => m.id === module.id) ?? module, param.id)))}
      />
    </div>
  );
}

/**
 * What the module does, and what it has besides the knobs on its tile: its choices, and
 * whether its inputs follow the played note while nothing is patched into them.
 */
function ModuleInspector({ module, def }: { module: ModuleInstance; def: ModuleDef }) {
  const cables = useView((v) => v.cables);
  const inVoices = useView((v) => placement(v, module) === "inside");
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
          placeholder={def.block ? "Block" : def.name}
          maxLength={MAX_MODULE_NAME}
          spellCheck={false}
          onChange={(e) =>
            useEditor.getState().applyView((doc) => ops.renameModule(doc, module.id, e.target.value), `module-name:${module.id}`)
          }
        />
        {module.name?.trim() && <span className="inspector-type">{def.block ? "Block" : def.name}</span>}
        <button
          type="button"
          className={`inspector-bypass${module.bypassed ? " inspector-bypass-on" : ""}`}
          aria-pressed={!!module.bypassed}
          title={module.bypassed ? "Bypassed: not in the patch (⌘B)" : "Bypass: take out of the patch (⌘B)"}
          onClick={() => useEditor.getState().applyView((doc) => ops.toggleBypass(doc, new Set([module.id])))}
        >
          Bypass
        </button>
      </header>

      {MODULE_DOCS[def.type] && (
        <section className="inspector-doc">
          <p>{MODULE_DOCS[def.type]}</p>
        </section>
      )}

      {def.block && (
        <section className="inspector-actions">
          <button type="button" className="button" onClick={() => openBlock(module.id)} title="Or double-click it, or ⌘↓">
            Open
          </button>
          <button type="button" className="button" onClick={() => void saveToLibrary(module)} title="Keep a copy in the library, for any patch: the Blocks group of the module browser">
            Save to library
          </button>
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
                    useEditor.getState().applyView((doc) => ops.setPrecord(doc, module.id, port.id, e.target.checked))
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
        <Select
          id="voice-mode"
          value={voicing.mode}
          items={[
            { value: "poly", label: "Poly" },
            { value: "mono", label: "Mono" },
          ]}
          onChange={(mode) => set({ mode: mode as Voicing["mode"] })}
        />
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
            <Select
              id="voice-priority"
              value={voicing.priority}
              items={PRIORITIES.map(([value, text]) => ({ value, label: text }))}
              onChange={(priority) => set({ priority: priority as NotePriority })}
            />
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
 * The patch's transposition: added to every note where it comes in, before any module gets
 * it. Changing it reloads the patch, as a change of the voices' mode does.
 */
function TransposeSettings() {
  const octaves = useEditor((s) => transposeOf(s.doc).octaves);
  const semitones = useEditor((s) => transposeOf(s.doc).semitones);
  const apply = useEditor((s) => s.apply);
  const whole = (text: string) => Math.round(Number(text));
  return (
    <section title="Every note the keys play is moved by this before anything in the patch gets it">
      <h3>Transpose</h3>
      <label className="inspector-field">
        <span>Octaves</span>
        <input
          type="number"
          min={-MAX_TRANSPOSE_OCTAVES}
          max={MAX_TRANSPOSE_OCTAVES}
          value={octaves}
          onChange={(e) => apply((doc) => ops.setTranspose(doc, { octaves: whole(e.target.value) }))}
        />
      </label>
      <label className="inspector-field">
        <span>Semitones</span>
        <input
          type="number"
          min={-MAX_TRANSPOSE_SEMITONES}
          max={MAX_TRANSPOSE_SEMITONES}
          value={semitones}
          onChange={(e) => apply((doc) => ops.setTranspose(doc, { semitones: whole(e.target.value) }))}
        />
      </label>
    </section>
  );
}

/**
 * Mono or stereo, for the whole patch. In stereo what a stereo output reaches runs twice,
 * left and right; in mono a stereo output gives its left.
 */
function ChannelSettings() {
  const stereo = useEditor((s) => !s.doc.mono);
  const apply = useEditor((s) => s.apply);
  return (
    <section>
      <h3>Routing</h3>
      <div
        className="inspector-param inspector-choice"
        title="Stereo: what a Reverb, Chorus, Room, Hall, Grains or Audio In feeds runs twice, left and right. Mono: only their left goes on."
      >
        <label htmlFor="patch-channels">Channels</label>
        <Select
          id="patch-channels"
          value={stereo ? "stereo" : "mono"}
          items={[
            { value: "mono", label: "Mono" },
            { value: "stereo", label: "Stereo" },
          ]}
          onChange={(channels) => apply((doc) => ops.setStereo(doc, channels === "stereo"))}
        />
      </div>
    </section>
  );
}

/** A unison group: what it does, and how many copies it runs. */
function GroupInspector({ group }: { group: UnisonGroup }) {
  const applyView = useEditor((s) => s.applyView);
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
            onChange={(e) => applyView((doc) => ops.setGroupSize(doc, group.id, Math.round(Number(e.target.value))))}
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
      <TransposeSettings />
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

/**
 * The Block open, with nothing in it selected: its name, and how its ports are made. Its
 * name is the Block's own, on the level it is on.
 */
function OpenBlockInspector() {
  const path = useEditor((s) => s.path);
  const block = useEditor((s) => blockAt(s.doc, s.path));
  // Numbers, not an array: a selector's result is compared by identity.
  const inputs = useView((v) => v.blockView?.inputs.length ?? 0);
  const outputs = useView((v) => v.blockView?.outputs.length ?? 0);
  if (!block) return null;
  const rename = (name: string) =>
    useEditor.getState().applyAt(path.slice(0, -1), (doc) => ops.renameModule(doc, block.id, name), `module-name:${block.id}`);
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  return (
    <>
      <header className="inspector-title category-utility">
        <span className="inspector-swatch" />
        <input
          className="heading-field inspector-name"
          type="text"
          aria-label="Block name"
          value={block.name ?? ""}
          placeholder="Block"
          maxLength={MAX_MODULE_NAME}
          spellCheck={false}
          onChange={(e) => rename(e.target.value)}
        />
      </header>
      <section className="inspector-doc">
        <p>
          {plural(inputs, "input")} on the left, {plural(outputs, "output")} on the right. A cable from a port inside dropped on a
          shelf's + makes a port like it; from a setting's input, the Block gets its knob too.
        </p>
      </section>
    </>
  );
}

/** A port of the Block open, selected on its frame's shelf: its name, its knob, its place, or none. */
function BlockPortInspector({ id }: { id: string }) {
  const path = useEditor((s) => s.path);
  const block = useEditor((s) => blockAt(s.doc, s.path));
  const content = block?.block;
  if (!content) return null;
  const input = content.inputs.find((p) => p.id === id);
  const port = input ?? content.outputs.find((p) => p.id === id);
  if (!port) return null;
  const list = input ? content.inputs : content.outputs;
  const at = list.indexOf(port);
  const apply = (edit: (doc: PatchDocument) => PatchDocument, key?: string) => useEditor.getState().apply(edit, key);
  const knob = input ? knobFor(content, id) : undefined;
  return (
    <>
      <header className="inspector-title category-utility">
        <span className="inspector-swatch" />
        <input
          className="heading-field inspector-name"
          type="text"
          aria-label="Port name"
          value={port.label}
          maxLength={20}
          spellCheck={false}
          onChange={(e) => apply((doc) => renameBlockPort(doc, path, id, e.target.value), `port-name:${id}`)}
        />
        <span className="inspector-type">{input ? "Input" : "Output"}</span>
      </header>
      <section className="inspector-doc">
        <p>
          {input
            ? "What is cabled to it on the Block comes in here. With nothing there, what it goes to inside is as if unpatched."
            : "What is cabled to it here goes out of the Block from it."}
        </p>
      </section>
      {input && (
        <section>
          <label className="inspector-check" title={knob ? undefined : "Cable it inside to a setting's input to give it that knob."}>
            <input
              type="checkbox"
              disabled={!knob && !port.knob}
              checked={!!port.knob}
              onChange={(e) => apply((doc) => setBlockKnob(doc, path, id, e.target.checked))}
            />
            <span>Knob on the Block</span>
          </label>
        </section>
      )}
      <section className="inspector-actions">
        <button type="button" className="button" disabled={at === 0} onClick={() => apply((doc) => moveBlockPort(doc, path, id, -1))}>
          Move up
        </button>
        <button type="button" className="button" disabled={at === list.length - 1} onClick={() => apply((doc) => moveBlockPort(doc, path, id, 1))}>
          Move down
        </button>
        <button type="button" className="button" onClick={() => useEditor.getState().deleteSelection()}>
          Remove
        </button>
      </section>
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
          onChange={(e) => useEditor.getState().applyView((doc) => ops.setCommentText(doc, module.id, e.target.value), `comment:${module.id}`)}
        />
      </section>
    </>
  );
}

export function Inspector() {
  const selection = useEditor((s) => s.selection);
  const selectedPort = useEditor((s) => s.selectedPort);
  const inBlock = useEditor((s) => s.path.length > 0);
  const modules = useView((v) => v.modules);
  const cables = useView((v) => v.cables);
  const groups = useView((v) => groupsOf(v));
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
      ) : selectedPort ? (
        <BlockPortInspector id={selectedPort} />
      ) : inBlock ? (
        <OpenBlockInspector />
      ) : (
        <PatchInspector />
      )}
    </aside>
  );
}
