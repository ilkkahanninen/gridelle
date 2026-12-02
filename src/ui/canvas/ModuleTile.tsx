import { openBlock } from "../../state/blocks";
import { CommentTile } from "./CommentTile";
import { memo, useRef, useState } from "react";
import * as ops from "../../core/model/ops";
import { KNOBS_PER_PAGE, SAMPLE_PARAM, sampleLetter, type ModuleInstance } from "../../core/model/types";
import { formatParam, fromNormalized, parseParam, toNormalized } from "../../core/modules/params";
import type { ModuleDef, ParamDef, PortDef } from "../../core/modules/types";
import { assignToArmed } from "../../state/assign";
import { useEditor } from "../../state/store";
import { useUi } from "../../state/ui";
import { Knob } from "../controls/Knob";
import { GLYPHS } from "../palette/glyphs";
import { precordText } from "../precordText";
import { MOD_INDENT, PORT_INSET, portInset, portOffset, tileRect } from "./geometry";
import { ScopeView } from "./ScopeView";
import { ValueView } from "./ValueView";
import { noteReading, reading } from "./reading";

interface TileProps {
  module: ModuleInstance;
  def: ModuleDef;
  selected: boolean;
  /** Pixel offset while the tile is being dragged. */
  offset: { x: number; y: number } | null;
  /** The drag would land on another module. */
  blocked: boolean;
  /** Ports that currently have a cable, as `in:<id>` / `out:<id>`. */
  connected: ReadonlySet<string>;
  /** The port a module in hand would be cabled to, as `in:<id>` / `out:<id>`. */
  dropTarget: string | null;
  /** The tile is in the voice area: its pre-cords follow the voice's note, not the keyboard. */
  inVoices: boolean;
  onTilePointerDown(e: React.PointerEvent, id: string): void;
  onPortPointerDown(e: React.PointerEvent, id: string, port: string, side: "in" | "out"): void;
}

/**
 * The click that last put a setting on an Organelle knob. A second click on the same tile
 * knob straight after it is the rest of a double-click: it neither assigns again nor
 * resets the value.
 */
let lastAssigned = { knob: "", at: 0 };
const DOUBLE_CLICK_MS = 500;

/**
 * A knob's value typed in, in the place of its label: it starts with the value as the label
 * shows it, selected. Enter or leaving the field sets what was typed (an undo step of its
 * own, kept in range by `setParam`; text that is not a value changes nothing), Escape
 * leaves the value as it was.
 */
function ValueField({ module, param, value, onDone }: { module: ModuleInstance; param: ParamDef; value: number; onDone(): void }) {
  const done = useRef(false);
  const finish = (text: string | null) => {
    if (done.current) return;
    done.current = true;
    const typed = text === null ? null : parseParam(param, text);
    if (typed !== null) useEditor.getState().applyView((doc) => ops.setParam(doc, module.id, param.id, typed));
    onDone();
  };
  return (
    <input
      className="tile-knob-field"
      type="text"
      aria-label={param.label}
      defaultValue={formatParam(param, value)}
      spellCheck={false}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(e.currentTarget.value);
        else if (e.key === "Escape") finish(null);
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}

/** The sign a modulation input has for a name: it moves the input above it up and down. */
const MODULATES = "±";

function ParamKnob({ module, param, size, name = param.label }: { module: ModuleInstance; param: ParamDef; size: number; name?: string }) {
  const [active, setActive] = useState(false);
  // The value is being typed in, in the place of the label.
  const [editing, setEditing] = useState(false);
  const value = ops.paramValue(module, param.id);
  // The knob page and Organelle knob (0–3) that play this parameter, as one number so that
  // the selector's result compares equal from edit to edit; -1 for none.
  const slot = useEditor((s) => {
    // Knob pages name the patch's modules: inside a Block, none are on them.
    const found = s.path.length > 0 ? null : ops.findAssignment(s.doc, module.id, param.id);
    return found ? found.page * KNOBS_PER_PAGE + found.knob : -1;
  });
  const page = Math.floor(slot / KNOBS_PER_PAGE);
  const hardwareKnob = slot < 0 ? 0 : (slot % KNOBS_PER_PAGE) + 1;
  const pageName = useEditor((s) => ops.pageAt(s.doc, page).name || ops.defaultPageName(page));
  const onShownPage = useUi((s) => s.knobPage === page);
  return (
    <div
      // A knob named by a sign (a modulation input's amount) shows it larger, but not its value.
      className={`tile-knob${!active && !editing && name !== param.label ? " tile-knob-sign" : ""}`}
      // Not while something is being dragged across the tile: the label would keep showing the value.
      onPointerEnter={(e) => e.buttons === 0 && setActive(true)}
      onPointerLeave={(e) => e.buttons === 0 && setActive(false)}
      onPointerUp={(e) => !e.currentTarget.matches(":hover") && setActive(false)}
      // While an Organelle knob is armed, a click here assigns this setting instead of turning the knob.
      onPointerDownCapture={(e) => {
        if (e.button !== 0) return;
        const knob = `${module.id}:${param.id}`;
        const again = lastAssigned.knob === knob && e.timeStamp - lastAssigned.at < DOUBLE_CLICK_MS;
        if (!again && !assignToArmed(module.id, param.id)) return;
        e.stopPropagation();
        e.preventDefault();
        if (!again) lastAssigned = { knob, at: e.timeStamp };
      }}
      onDoubleClickCapture={(e) => e.timeStamp - lastAssigned.at < 2 * DOUBLE_CLICK_MS && e.stopPropagation()}
      title={`${param.label}: ${formatParam(param, value)}${hardwareKnob > 0 ? ` (${pageName}, knob ${hardwareKnob})` : ""}`}
    >
      <Knob
        size={size}
        value={toNormalized(param, value)}
        defaultValue={toNormalized(param, param.default)}
        label={
          editing ? (
            <ValueField module={module} param={param} value={value} onDone={() => setEditing(false)} />
          ) : active ? (
            formatParam(param, value)
          ) : (
            name
          )
        }
        onLabelDoubleClick={() => setEditing(true)}
        ariaLabel={param.label}
        onChange={(position) =>
          useEditor
            .getState()
            .applyView((doc) => ops.setParam(doc, module.id, param.id, fromNormalized(param, position)), `param:${module.id}:${param.id}`)
        }
      />
      {hardwareKnob > 0 && (
        <button
          className={`tile-knob-badge page-color-${page}${onShownPage ? " tile-knob-badge-shown" : ""}`}
          title={`${pageName}, knob ${hardwareKnob}. Click to show this knob page.`}
          aria-label={`Show knob page ${pageName}`}
          onClick={() => useUi.setState({ knobPage: page })}
        >
          {hardwareKnob}
        </button>
      )}
    </div>
  );
}

function Port({
  module,
  def,
  port,
  side,
  index,
  cabled,
  target,
  inVoices,
  onPointerDown,
}: {
  module: ModuleInstance;
  def: ModuleDef;
  port: PortDef;
  side: "in" | "out";
  index: number;
  cabled: boolean;
  target: boolean;
  inVoices: boolean;
  onPointerDown: TileProps["onPortPointerDown"];
}) {
  const precord = side === "in" && !cabled && port.precord && (module.precords?.[port.id] ?? true) ? port.precord : null;
  // A note input with no cable gets the keyboard's notes.
  const keyboard = side === "in" && !cabled && port.kind === "notes";
  // The same input with its pre-cord switched off: a click switches it on again.
  const idle = side === "in" && !cabled && port.precord && !precord ? port.precord : null;
  // An input in a row that has a knob: the knob's label names the row.
  const knobbed = side === "in" && def.layout === "rows" && !!port.param;
  // A modulation input is named by its sign; the tooltip says what it moves.
  const moves = side === "in" && port.modulates ? def.inputs.find((p) => p.id === port.modulates) : undefined;
  // Left and right on one port. In a mono patch it passes one channel, and is drawn as any.
  const stereo = useEditor((s) => !s.doc.mono) && !!port.stereo;
  const hint = keyboard
    ? `${port.label}: the keyboard's, until you patch a cable in from another note output.`
    : moves
    ? `${port.label} input: moves ${moves.label}${port.param ? ", as far as its knob says" : ""}.`
    : precord
    ? `${port.label}: follows ${precordText(precord, inVoices)} until you patch a cable in. Click to turn that off.`
    : idle
      ? `${port.label} input: click to make it follow ${precordText(idle, inVoices)}`
      : side === "in" && port.param && port.unpatched !== undefined
        ? `${port.label} input: multiplies the ${port.label} knob. ${port.unpatched} with nothing patched.`
        : `${port.label} ${side === "in" ? "input" : "output"}${stereo ? ", stereo: left and right in one cable" : ""}`;
  return (
    <div
      className={`port port-${side} hint-${port.hint}${cabled ? " port-cabled" : ""}${precord || keyboard ? " port-precord" : ""}${target ? " port-target" : ""}${knobbed ? " port-knobbed" : ""}${stereo ? " port-stereo" : ""}`}
      style={{ top: portOffset(def, index), [side === "in" ? "left" : "right"]: portInset(def, side, index) }}
      data-port-module={module.id}
      data-port-id={port.id}
      data-port-side={side}
      title={hint}
      onPointerDown={(e) => onPointerDown(e, module.id, port.id, side)}
    >
      <span className="port-dot" />
      <span className={`port-label${moves ? " port-label-sign" : ""}`}>{moves ? MODULATES : port.label}</span>
    </div>
  );
}

/** The module's picture from the browser, in the colour of its category. */
/** A typed value as a tile shows it: up to three decimals, and none it does not need. */
const shownValue = (value: number) => String(Number(value.toFixed(3)));

function Glyph({ type, className }: { type: string; className: string }) {
  const path = GLYPHS[type];
  return path ? (
    <svg className={`tile-glyph ${className}`} viewBox="0 0 28 20" aria-hidden="true">
      <path d={path} />
    </svg>
  ) : null;
}

/** A setting the module's choice leaves unused (`ParamDef.onlyWhen`): its knob is drawn faded. */
function unused(module: ModuleInstance, def: ModuleDef, param: ParamDef): boolean {
  if (!param.onlyWhen) return false;
  const choice = def.params.find((p) => p.id === param.onlyWhen!.param);
  return !param.onlyWhen.values.includes(module.params[param.onlyWhen.param] ?? choice?.default ?? 0);
}

export const ModuleTile = memo(function ModuleTile({
  module,
  def,
  selected,
  offset,
  blocked,
  connected,
  dropTarget,
  inVoices,
  onTilePointerDown,
  onPortPointerDown,
}: TileProps) {
  if (def.comment) {
    return <CommentTile module={module} def={def} selected={selected} offset={offset} blocked={blocked} onTilePointerDown={onTilePointerDown} />;
  }
  const rect = tileRect(module, def);
  const classes = ["tile", `category-${def.category}`];
  if (selected) classes.push("tile-selected");
  if (offset) classes.push("tile-dragging");
  if (blocked) classes.push("tile-blocked");
  if (module.bypassed) classes.push("tile-bypassed");
  // A tile one cell wide has no room for the picture beside its name: it goes below.
  const narrow = def.width === 1;
  if (narrow) classes.push("tile-narrow");
  const rows = def.layout === "rows";
  if (rows) classes.push("tile-rows");
  if (def.tap) classes.push("tile-tap");
  // Below the name is the first row: a narrow tile whose first row has a knob (the
  // Attenuator, the Knob) has no room there for the picture. A typed value is shown there
  // instead of it on a tile with no knobs (the Constant's); the Knob's are in the settings pane.
  const knobs = def.params.some((p) => !p.entry && !p.options);
  const entry = knobs ? undefined : def.params.find((p) => p.entry);
  const picture = !entry && (!narrow || !(rows && def.inputs[0]?.param));
  // The sample a sample module (or a Wavetable oscillator) is on, as the Samples pane names it.
  const sample = def.params.some((p) => p.id === SAMPLE_PARAM) ? sampleLetter(Math.round(ops.paramValue(module, SAMPLE_PARAM))) : null;

  return (
    <div
      className={classes.join(" ")}
      style={{
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        transform: offset ? `translate(${offset.x}px, ${offset.y}px)` : undefined,
      }}
      data-module={module.id}
      onPointerDown={(e) => onTilePointerDown(e, module.id)}
      // A Block opens with a double-click, but not on its ports or knobs, which have their own.
      onDoubleClick={
        def.block
          ? (e) => {
              if (!(e.target as HTMLElement).closest(".port, .tile-knob")) openBlock(module.id);
            }
          : undefined
      }
      title={def.block ? "Double-click to open it" : undefined}
    >
      <div className="tile-name">
        {!narrow && <Glyph type={def.type} className="tile-glyph-name" />}
        <span>{ops.moduleName(module, def)}</span>
        {sample && (
          <span className="tile-sample" aria-label={`Sample ${sample}`}>
            {sample}
          </span>
        )}
      </div>
      {narrow && picture && <Glyph type={def.type} className="tile-glyph-body" />}
      {entry && <span className="tile-value">{shownValue(ops.paramValue(module, entry.id))}</span>}
      {def.tap === "picture" && <ScopeView module={module} />}
      {def.tap === "number" && <ValueView module={module} format={reading} />}
      {def.tap === "note" && <ValueView module={module} format={noteReading} />}
      {/* A modulation input is joined to the input it moves, the row above it, from which it is indented. */}
      {def.inputs.map(
        (port, i) =>
          port.modulates && (
            <span
              key={`link-${port.id}`}
              className="tile-mod-link"
              style={{ top: portOffset(def, i - 1), height: portOffset(def, i) - portOffset(def, i - 1), left: PORT_INSET, width: MOD_INDENT }}
            />
          ),
      )}
      {def.inputs.map((port, i) => (
        <Port
          key={port.id}
          module={module}
          def={def}
          port={port}
          side="in"
          index={i}
          cabled={connected.has(`in:${port.id}`)}
          target={dropTarget === `in:${port.id}`}
          inVoices={inVoices}
          onPointerDown={onPortPointerDown}
        />
      ))}
      {def.outputs.map((port, i) => (
        <Port
          key={port.id}
          module={module}
          def={def}
          port={port}
          side="out"
          index={i}
          cabled={connected.has(`out:${port.id}`)}
          target={dropTarget === `out:${port.id}`}
          inVoices={inVoices}
          onPointerDown={onPortPointerDown}
        />
      ))}
      {/* One row per input: its port on the left and, if it has a setting, that knob beside it.
          Choices have no knob: they are made in the inspector. */}
      {rows &&
        def.inputs.map((port, i) => {
          const param = def.params.find((p) => p.id === port.param);
          return (
            param && (
              <div
                key={param.id}
                className={unused(module, def, param) ? "tile-row-knob tile-row-unused" : "tile-row-knob"}
                style={{ top: portOffset(def, i), ...(port.modulates ? { marginLeft: MOD_INDENT } : {}) }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <ParamKnob module={module} param={param} size={24} name={port.modulates ? MODULATES : undefined} />
              </div>
            )
          );
        })}
    </div>
  );
});
