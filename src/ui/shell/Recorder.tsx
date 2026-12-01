import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as files from "../../bridge/files";
import { usePreview } from "../../state/preview";
import { clock, discardTake, saveTake, setWaitForKey, showTake, startRecording, stopRecording, useRecording } from "../../state/recording";
import { useEditor } from "../../state/store";
import { Waveform } from "../samples/SamplesPane";
import "./Recorder.css";

/** Room kept between the popover and the window's edge. */
const EDGE = 8;

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** The take, under its chip: its picture and length, Save… and Discard. Esc or a press elsewhere closes it. */
function TakePopover({ anchor }: { anchor: RefObject<HTMLElement | null> }) {
  const take = useRecording((s) => s.take);
  const problem = useRecording((s) => s.problem);
  const name = useEditor((s) => s.doc.name);
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const at = anchor.current?.getBoundingClientRect();
    const width = box.current?.offsetWidth ?? 0;
    if (!at) return;
    setPlace({ left: Math.max(EDGE, Math.min(at.right - width, window.innerWidth - width - EDGE)), top: at.bottom + 6 });
  }, [anchor]);

  useEffect(() => {
    const onPress = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!box.current?.contains(target) && !anchor.current?.contains(target)) showTake(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      showTake(false);
    };
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [anchor]);

  if (!take) return null;
  const { info, savedAs } = take;
  return createPortal(
    <div ref={box} className="take" role="dialog" aria-label="The take" style={place ?? { visibility: "hidden" }}>
      <Waveform peaks={info.peaks} />
      <p className="take-length">
        {clock(info.seconds)}
        {info.limited && <span className="take-note">Stopped at the one-hour limit</span>}
      </p>
      {info.lostMs > 0 && <p className="take-problem">{Math.round(info.lostMs)} ms are missing: the disk did not keep up.</p>}
      {savedAs && (
        <p className="take-saved">
          Saved as{" "}
          <button type="button" className="take-file" title="Show in the file manager" onClick={() => void files.revealFile(savedAs)}>
            {fileName(savedAs)}
          </button>
        </p>
      )}
      {problem && <p className="take-problem">{problem}</p>}
      <div className="take-actions">
        <button type="button" className="button button-primary" onClick={() => void saveTake(name)}>
          Save…
        </button>
        <button type="button" className="button" onClick={() => void discardTake()}>
          Discard
        </button>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Record what the preview plays (`state/recording.ts`): Record and Stop, the option to start
 * at the first key, the time while recording, and the last take, which opens to be saved.
 * Only where the preview runs.
 */
export function Recorder() {
  const running = usePreview((s) => s.engine.kind === "ready");
  const { phase, waitForKey, seconds, take, problem, open } = useRecording();
  const chip = useRef<HTMLButtonElement>(null);

  if (!running) return null;
  const busy = phase !== "idle";
  const label = phase === "waiting" ? "Stop waiting" : busy ? "Stop recording" : waitForKey ? "Record from the first key" : "Record";
  return (
    <div className="recorder">
      <div className="recorder-strip">
        <button
          type="button"
          className={`recorder-button recorder-${phase}`}
          disabled={phase === "stopping"}
          aria-label={label}
          title={label}
          onClick={() => void (busy ? stopRecording() : startRecording())}
        >
          <span className="recorder-mark" />
        </button>
        <button
          type="button"
          className={`recorder-key${waitForKey ? " recorder-key-on" : ""}`}
          disabled={busy}
          aria-pressed={waitForKey}
          aria-label="Start on the first key"
          title="Start on the first key"
          onClick={() => setWaitForKey(!waitForKey)}
        >
          <svg viewBox="0 0 20 14" aria-hidden="true">
            <rect x="1" y="1" width="18" height="12" rx="2" />
            <path d="M5.5 8V13M10 8V13M14.5 8V13" />
            <path className="recorder-key-black" d="M4.5 1H6.5V8H4.5ZM9 1H11V8H9ZM13.5 1H15.5V8H13.5Z" />
          </svg>
        </button>
      </div>
      {phase === "waiting" && <span className="recorder-status">Waiting for a key</span>}
      {(phase === "recording" || phase === "stopping") && <span className="recorder-status recorder-time">{clock(seconds)}</span>}
      {phase === "idle" && take && (
        <button
          ref={chip}
          type="button"
          className={`recorder-take${open ? " recorder-take-open" : ""}`}
          aria-expanded={open}
          title={take.savedAs ? `The last take, saved as ${fileName(take.savedAs)}` : "The last take, not saved"}
          onClick={() => showTake(!open)}
        >
          <span className={take.savedAs ? "recorder-take-dot recorder-take-saved" : "recorder-take-dot"} />
          {clock(take.info.seconds)}
        </button>
      )}
      {phase === "idle" && !take && problem && (
        <span className="status status-error" title={problem}>
          Not recorded
        </span>
      )}
      {phase === "idle" && open && take && <TakePopover anchor={chip} />}
    </div>
  );
}
