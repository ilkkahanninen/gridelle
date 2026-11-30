import { useMemo } from "react";
import { flatSource, flattenBlocks } from "../../core/compiler/blocks";
import { playedDocument } from "../../core/compiler/built";
import { stereoFlow } from "../../core/compiler/stereo";
import { sameCable } from "../../core/model/ops";
import type { Cable, PortRef } from "../../core/model/types";
import type { SignalHint } from "../../core/modules/types";
import { useEditor, useView } from "../../state/store";
import { useUi } from "../../state/ui";
import { cablePath, type Point } from "./geometry";
import { portUnder } from "./GridCanvas";

interface Props {
  cables: Cable[];
  portPoint(ref: PortRef, side: "in" | "out"): Point | null;
  hintOf(cable: Cable): SignalHint;
  /** Cables that the drop in progress would patch. */
  preview: { from: Point; to: Point; hint: SignalHint }[];
  /** Cables that drop would take out; the preview stands in for them. */
  replaced: Cable[];
  onPortPointerDown(e: React.PointerEvent, module: string, port: string, side: "in" | "out"): void;
}

/**
 * All cables, plus the one being dragged and those a module in hand would get. Drawn
 * above the tiles, as in a real patch bay.
 */
export function CableLayer({ cables, portPoint, hintOf, preview, replaced, onPortPointerDown }: Props) {
  const selectedCable = useEditor((s) => s.selectedCable);
  const modules = useView((v) => v.modules);
  // Which cables carry both channels, as the patch plays: bypassed modules out of it, and
  // the Blocks flattened, a cable's source followed through their ports (`flatSource`).
  const doc = useEditor((s) => s.doc);
  const path = useEditor((s) => s.path);
  const flow = useMemo(() => {
    const flat = flattenBlocks(playedDocument(doc));
    return stereoFlow({ mono: doc.mono, modules: flat.modules, cables: flat.cables });
  }, [doc]);
  const carriesStereo = (cable: Cable) => {
    const from = flatSource(doc, path, cable.from);
    return !!from && flow.carriesStereo({ from, to: cable.to });
  };
  // A cable to or from a bypassed module carries nothing there.
  const bypassed = new Set(modules.filter((m) => m.bypassed).map((m) => m.id));
  const drag = useUi((s) => s.cableDrag);

  const dragFrom = drag && portPoint(drag.anchor, drag.anchorSide);
  const dragHint = drag
    ? drag.anchorSide === "out"
      ? hintOf({ from: drag.anchor, to: drag.anchor })
      : "audio"
    : null;

  return (
    <svg className="cables" width="1" height="1">
      {cables.map((cable) => {
        // The cable being re-patched is drawn by the drag preview instead.
        if (drag?.detached && sameCable(drag.detached, cable)) return null;
        if (replaced.includes(cable)) return null;
        const from = portPoint(cable.from, "out");
        const to = portPoint(cable.to, "in");
        if (!from || !to) return null;
        const d = cablePath(from, to);
        const selected = !!selectedCable && sameCable(selectedCable, cable);
        const stereo = carriesStereo(cable);
        return (
          <g
            key={`${cable.from.module}.${cable.from.port}>${cable.to.module}.${cable.to.port}`}
            className={`cable hint-${hintOf(cable)}${selected ? " cable-selected" : ""}${stereo ? " cable-stereo" : ""}${
              bypassed.has(cable.from.module) || bypassed.has(cable.to.module) ? " cable-bypassed" : ""
            }`}
            onPointerDown={(e) => {
              // A cable's end lies on top of its port; a press there is meant for the port.
              const port = portUnder(e.clientX, e.clientY);
              if (port) {
                onPortPointerDown(e, port.module, port.port, port.side);
                return;
              }
              e.stopPropagation();
              useEditor.getState().selectCable(cable);
            }}
          >
            <path className="cable-hit" d={d} />
            <path className="cable-shadow" d={d} />
            <path className="cable-line" d={d} />
            {stereo && <path className="cable-gap" d={d} />}
          </g>
        );
      })}
      {drag && dragFrom && (
        <path
          className={`cable-line cable-dragging hint-${dragHint}`}
          d={drag.anchorSide === "out" ? cablePath(dragFrom, drag.cursor) : cablePath(drag.cursor, dragFrom)}
        />
      )}
      {preview.map(({ from, to, hint }, i) => (
        <path key={i} className={`cable-line cable-dragging hint-${hint}`} d={cablePath(from, to)} />
      ))}
    </svg>
  );
}
