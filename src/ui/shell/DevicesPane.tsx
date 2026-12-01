import { useEffect, useState } from "react";
import { engine } from "../../bridge/engine";
import { chooseDevice, chooseMidi, chooseOutput, loadLoop, playLoop, refreshDevices, restartLoop, setLoopLevel, useDevices } from "../../state/devices";
import { usePreview } from "../../state/preview";
import { Knob } from "../controls/Knob";
import { Select } from "../controls/Select";
import { noteReading } from "../canvas/reading";
import { Waveform } from "../samples/SamplesPane";
import "./DevicesPane.css";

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
 * The editor's devices, for the side pane of that name: the audio output the preview plays
 * through; what plays into the patch's Audio In, an audio input device or a sound file over
 * and over (to hear what a patch does to an instrument); and the MIDI keyboard whose notes
 * play it. Not saved with the patch; remembered between runs (`state/devices.ts`).
 */

/** A list of devices: the default first (named, when it is known), then each by name, and a remembered one that is not connected as such. */
function deviceItems(chosen: string | null, names: string[], defaultName: string | null) {
  return [
    { value: "", label: defaultName ? `System default (${defaultName})` : "System default" },
    ...names.map((name) => ({ value: name, label: name })),
    ...(chosen && !names.includes(chosen) ? [{ value: chosen, label: `${chosen} (not connected)` }] : []),
  ];
}

export function DevicesPane() {
  const { output, outputs, defaultOutput, outputProblem } = useDevices();
  const { kind, device, loop, level, devices, defaultDevice, deviceProblem, loopProblem, loading, midi, midiInputs, midiProblem, midiNote } = useDevices();
  const running = usePreview((s) => s.engine.kind === "ready");
  const openProblem = usePreview((s) => s.inputProblem);

  // Devices come and go: the list is asked for again whenever the pane opens.
  useEffect(() => void refreshDevices(), []);

  if (!running) {
    return (
      <div className="input-pane">
        <p>The audio and MIDI devices are the desktop app's, where the audio preview runs.</p>
      </div>
    );
  }

  return (
    <div className="input-pane">

      <section className="input-source">
        <h3>Audio output</h3>
        <Select value={output ?? ""} items={deviceItems(output, outputs, defaultOutput)} label="Audio output device" onChange={(name) => void chooseOutput(name || null)} />
        {outputProblem && <p className="input-problem">{outputProblem}</p>}
      </section>

      <h4 className="input-group">Audio input</h4>

      <section className={kind === "device" ? "input-source input-source-on" : "input-source"}>
        <label className="input-choice">
          <input type="radio" name="input-source" checked={kind === "device"} onChange={() => void chooseDevice(device)} />
          <h3>Input device</h3>
        </label>
        <Select value={device ?? ""} items={deviceItems(device, devices, defaultDevice)} label="Audio input device" onChange={(name) => void chooseDevice(name || null)} />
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

      <h4 className="input-group">MIDI</h4>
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
        {midi && !midiProblem && midiNote && (
          <p className="input-midi-note">
            Last note: {noteReading(midiNote.pitch)}
            {midiNote.held ? ", held" : ""}
          </p>
        )}
        {midiProblem && <p className="input-problem">{midiProblem}</p>}
      </section>
    </div>
  );
}
