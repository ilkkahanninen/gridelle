import { flatId } from "../../core/compiler/blocks";
import { useEditor, useView } from "../../state/store";
import { useEffect, useRef } from "react";
import { engine } from "../../bridge/engine";
import * as ops from "../../core/model/ops";
import type { ModuleInstance } from "../../core/model/types";
import { SCOPE_HOLD, SCOPE_RANGES, SCOPE_TIMES } from "../../core/modules/registry";
import { usePreview } from "../../state/preview";

/** Pictures a second. The audio is not affected by how often the picture is asked for. */
const FRAME_MS = 33;
/** Up to this width a wave is held still by triggering; a slower picture rolls. */
const TRIGGER_UP_TO_MS = 100;
/** The colour of each input's line, as custom properties of the picture (`canvas.css`). */
const TRACE_COLOURS = ["--scope-first", "--scope-second"];

/** A number for the corner of the picture: three figures, no trailing zeros. */
const label = (value: number) => String(Number(value.toPrecision(3)));

/** Whether a cable comes into the input `port` of the module `id` on the grid shown. */
const useCabled = (id: string, port: string) => useView((view) => view.cables.some((c) => c.to.module === id && c.to.port === port));

/**
 * The picture on a Scope tile: what the module's inputs carry in the preview, In 2 in a
 * colour of its own. The engine hands over the latest stretch as a lowest and a highest
 * value for each column, for both inputs, and this draws a line through each about thirty
 * times a second. An input with no cable is not drawn (In 1 is, when neither has one).
 */
export function ScopeView({ module }: { module: ModuleInstance }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The scope's number in the loaded patch, from 1; 0 while it has none. In a Block it goes
  // by the id it has in the flattened patch.
  const id = useEditor((s) => flatId(s.path, module.id));
  const number = usePreview((s) => s.scopes[id] ?? 0);
  const sampleRate = usePreview((s) => (s.engine.kind === "ready" ? s.engine.sampleRate : 0));
  const time = SCOPE_TIMES[ops.paramValue(module, "time")] ?? SCOPE_TIMES[0];
  const choice = ops.paramValue(module, "range");
  // Half the height of the picture in signal units, or null to fit what is there.
  const range = SCOPE_RANGES[choice - 1] ?? null;
  // Fit what has been there since Auto hold was chosen or reset, not only what is there now
  // (Dynamic fits what is there now).
  const hold = choice === SCOPE_HOLD;
  const second = useCabled(module.id, "in2");
  const first = useCabled(module.id, "in") || !second;
  // The lowest and highest value seen while holding. A ref, so that it outlasts the drawing
  // starting again (a new Time, the patch reloaded) and the Reset button can clear it.
  const held = useRef<[number, number] | null>(null);

  useEffect(() => {
    if (!hold) held.current = null;
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const style = getComputedStyle(canvas);
    const colour = (name: string) => style.getPropertyValue(name).trim();
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.scale(ratio, ratio);
    context.font = `10px ${colour("--mono") || "monospace"}`;
    const shown = [first, second];

    // What a fitted picture spans. It widens at once and narrows slowly, so that it does not twitch.
    let fitted: [number, number] | null = null;

    const draw = (pictures: number[][], note = "") => {
      context.clearRect(0, 0, width, height);
      // Each input drawn, In 2 first, so that In 1 is on top where they meet.
      const traces = [1, 0].filter((input) => shown[input] && (pictures[input]?.length ?? 0) > 0).map((input) => ({ picture: pictures[input], colour: colour(TRACE_COLOURS[input]) }));
      let [bottom, top] = range === null ? [-1, 1] : [-range, range];
      // The numbers in the corners: the edges of a fixed picture, the extremes of a fitted one.
      let [least, most] = [bottom, top];
      let extremes: [number, number] | null = null;
      for (const { picture } of traces) {
        for (const value of picture) extremes = extremes ? [Math.min(extremes[0], value), Math.max(extremes[1], value)] : [value, value];
      }
      if (hold && extremes) {
        held.current = held.current ? [Math.min(held.current[0], extremes[0]), Math.max(held.current[1], extremes[1])] : extremes;
      }
      if (hold) extremes = held.current;
      if (range === null && extremes) {
        const [low, high] = extremes;
        [least, most] = [low, high];
        // A flat line gets room around it in proportion to its size.
        const margin = Math.max((high - low) * 0.1, Math.abs(high) * 0.05, 0.01);
        const wanted: [number, number] = [low - margin, high + margin];
        // Holding, the picture only ever widens, and the held range is all there is to it.
        fitted =
          fitted && !hold
            ? [Math.min(wanted[0], fitted[0] + (wanted[0] - fitted[0]) * 0.1), Math.max(wanted[1], fitted[1] + (wanted[1] - fitted[1]) * 0.1)]
            : wanted;
        [bottom, top] = fitted;
      }
      const y = (value: number) => height - ((value - bottom) / (top - bottom)) * height;

      // Zero, when it is in the picture.
      if (bottom < 0 && top > 0) {
        context.strokeStyle = colour("--line-strong");
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(0, Math.round(y(0)) + 0.5);
        context.lineTo(width, Math.round(y(0)) + 0.5);
        context.stroke();
      }

      // Each wave: down and up through the lowest and highest of each column.
      for (const { picture, colour: stroke } of traces) {
        const columns = picture.length / 2;
        context.strokeStyle = stroke;
        context.lineWidth = 1.5;
        context.lineJoin = "round";
        context.beginPath();
        for (let column = 0; column < columns; column++) {
          const x = columns === 1 ? width / 2 : (column / (columns - 1)) * width;
          const [low, high] = [picture[column * 2], picture[column * 2 + 1]];
          // Whichever end is nearer to where the line was comes first.
          const start = column > 0 && Math.abs(picture[column * 2 - 1] - high) < Math.abs(picture[column * 2 - 1] - low) ? high : low;
          if (column === 0) context.moveTo(x, y(start));
          else context.lineTo(x, y(start));
          context.lineTo(x, y(start === low ? high : low));
        }
        context.stroke();
      }

      // Text in the right-hand corners, on a patch of the background so the wave does not cross it.
      context.textAlign = "right";
      const write = (text: string, baseline: "top" | "middle" | "bottom", at: number) => {
        const across = context.measureText(text).width + 6;
        const down = baseline === "top" ? at : baseline === "bottom" ? at - 13 : at - 6.5;
        context.fillStyle = colour("--surface");
        context.globalAlpha = 0.8;
        context.fillRect(width - across, down, across, 13);
        context.globalAlpha = 1;
        context.fillStyle = colour("--text-dim");
        context.textBaseline = baseline;
        context.fillText(text, width - 3, baseline === "top" ? at + 2 : baseline === "bottom" ? at - 1 : at);
      };
      if (note) {
        write(note, "middle", height / 2);
      } else {
        write(label(most), "top", 0);
        write(label(least), "bottom", height);
      }
    };

    if (!sampleRate) {
      draw([], "No audio preview");
      return;
    }
    if (!number) {
      draw([], "Not drawn");
      return;
    }

    let stopped = false;
    let waiting = false;
    let last = 0;
    let frame = requestAnimationFrame(function tick(now: number) {
      if (stopped) return;
      frame = requestAnimationFrame(tick);
      if (waiting || now - last < FRAME_MS) return;
      last = now;
      waiting = true;
      const length = Math.max(2, Math.round((time / 1000) * sampleRate));
      engine
        .scope(number - 1, length, Math.round(width), time <= TRIGGER_UP_TO_MS)
        .then((pictures) => !stopped && draw(pictures))
        .catch(() => {})
        .finally(() => (waiting = false));
    });
    draw([]);
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
    };
  }, [number, sampleRate, time, range, hold, first, second]);

  return (
    <>
      <canvas ref={canvasRef} className="tile-scope" aria-label="Scope picture" />
      {hold && (
        <button
          type="button"
          className="tile-scope-reset"
          title="Forget the range seen so far, and fit the picture to what comes next"
          // Not a press on the tile: it neither selects nor moves it.
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={() => (held.current = null)}
        >
          Reset
        </button>
      )}
    </>
  );
}
