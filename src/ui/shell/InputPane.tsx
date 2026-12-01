import { useEffect, useState } from "react";
import { engine } from "../../bridge/engine";
import { chooseDevice, chooseMidi, hearsInput, loadLoop, playLoop, refreshDevices, restartLoop, setLoopLevel, useInput } from "../../state/input";
import { usePreview } from "../../state/preview";
import { useEditor } from "../../state/store";
import { Knob } from "../controls/Knob";
import { Select } from "../controls/Select";
import { noteReading } from "../canvas/reading";
import { Waveform } from "../samples/SamplesPane";
import "./InputPane.css";

/** How often the playhead is moved: a smooth line, at a small cost. */
const PLAYHEAD_MS = 50;

const length = (seconds: number) => (seconds < 60 ? `${seconds.toFixed(1)} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`);

/** The loop's picture, with a line where it is playing while it plays. */
function LoopPicture({ peaks, playing }: { peaks: number[]; playing: boolean }) {
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (!playing) return;
    let asking = false;
    const timer = window.setInterval(() => {
      if (asking) return;
      asking = true;
      engine
        .loopPosition()
        .then(setAt)
        .catch(() => {})
        .finally(() => (asking = false));
    }, PLAYHEAD_MS);
    return () => window.clearInterval(timer);
  }, [playing]);
  return (
    <div className="input-picture">
      <Waveform peaks={peaks} />
      {playing && <span className="input-playhead" style={{ left: `${at * 100}%` }} />}
    </div>
  );
}

/**
 * What plays into the patch here in the editor, for the side pane of that name: into its
 * Audio In an audio input device, or a sound file over and over (to hear what a patch does
 * to an instrument); and the notes of a MIDI keyboard. Not saved with the patch; remembered
 * between runs (`state/input.ts`).
 */
export function InputPane() {
  const { kind, device, loop, level, devices, defaultDevice, deviceProblem, loopProblem, loading, midi, midiInputs, midiProblem, midiNote } = useInput();
  const running = usePreview((s) => s.engine.kind === "ready");
  const openProblem = usePreview((s) => s.inputProblem);
  const hears = useEditor((s) => hearsInput(s.doc.modules));

  // Devices come and go: the list is asked for again whenever the pane opens.
  useEffect(() => void refreshDevices(), []);

  if (!running) {
    return (
      <div className="input-pane">
        <p>Playing into the patch needs the desktop app, where the audio preview runs.</p>
      </div>
    );
  }

  const deviceItems = [
    { value: "", label: defaultDevice ? `System default (${defaultDevice})` : "System default" },
    ...devices.map((name) => ({ value: name, label: name })),
    // A remembered device that is not connected is still shown as the one chosen.
    ...(device && !devices.includes(device) ? [{ value: device, label: `${device} (not connected)` }] : []),
  ];

  return (
    <div className="input-pane">
      <p>What plays into the patch here in the editor: its audio input, and a MIDI keyboard. None of it is saved with the patch.</p>
      {!hears && <p className="input-warning">This patch has no Audio In module: add one to hear the input.</p>}

      <section className={kind === "device" ? "input-source input-source-on" : "input-source"}>
        <label className="input-choice">
          <input type="radio" name="input-source" checked={kind === "device"} onChange={() => void chooseDevice(device)} />
          <h3>Audio device</h3>
        </label>
        <Select value={device ?? ""} items={deviceItems} label="Audio input device" onChange={(name) => void chooseDevice(name || null)} />
        <p>Open only while the patch has an Audio In.</p>
        {kind === "device" && (deviceProblem ?? openProblem) && <p className="input-problem">{deviceProblem ?? openProblem}</p>}
      </section>

      <section className={kind === "loop" ? "input-source input-source-on" : "input-source"}>
        <label className="input-choice">
          <input type="radio" name="input-source" checked={kind === "loop"} disabled={!loop || loading} onChange={() => loop && void playLoop(loop.path)} />
          <h3>Sample loop</h3>
        </label>
        {loop && (
          <>
            <p className="input-loop-name" title={loop.path}>
              <span>{loop.info.name}</span> {length(loop.info.seconds)}
            </p>
            <LoopPicture peaks={loop.info.peaks} playing={kind === "loop"} />
            <div className="input-loop-controls">
              <Knob value={level / 2} defaultValue={0.5} onChange={(value) => setLoopLevel(value * 2)} label="Level" ariaLabel="Level of the loop" size={36} />
              <button className="button" disabled={kind !== "loop"} onClick={restartLoop} title="Play the loop again from its beginning">
                Restart
              </button>
            </div>
          </>
        )}
        <button className="button" disabled={loading} onClick={() => void loadLoop()}>
          {loading ? "Reading…" : loop ? "Load another sound…" : "Load sound…"}
        </button>
        {loopProblem && <p className="input-problem">{loopProblem}</p>}
      </section>

      <section className={midi && !midiProblem ? "input-source input-source-on" : "input-source"}>
        <h3>MIDI keyboard</h3>
        <Select
          value={midi ?? ""}
          items={[
            { value: "", label: "None" },
            ...midiInputs.map((name) => ({ value: name, label: name })),
            ...(midi && !midiInputs.includes(midi) ? [{ value: midi, label: `${midi} (not connected)` }] : []),
          ]}
          label="MIDI keyboard"
          onChange={(name) => void chooseMidi(name || null)}
        />
        <p>Its notes play the patch, as the Organelle's keys do, on any channel.</p>
        {midi && !midiProblem && (
          <p className="input-midi-note">{midiNote ? `Last note: ${noteReading(midiNote.pitch)}${midiNote.held ? ", held" : ""}` : "Play a key to see it heard."}</p>
        )}
        {midiProblem && <p className="input-problem">{midiProblem}</p>}
      </section>
    </div>
  );
}
