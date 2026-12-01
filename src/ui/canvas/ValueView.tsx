import { useEffect, useState } from "react";
import { engine } from "../../bridge/engine";
import { flatId } from "../../core/compiler/blocks";
import type { ModuleInstance } from "../../core/model/types";
import { usePreview } from "../../state/preview";
import { useEditor } from "../../state/store";

/** How often the reading is taken: faster than this a changing number cannot be read. */
const READ_MS = 80;

/**
 * The reading on a Value or Pitch tile: the latest sample of what its input carries in the
 * preview, which the engine keeps as it does a Scope's, written by `format` (a number or a
 * note). A dash while there is nothing to show: no audio preview, or more Scopes and Values
 * than the engine has room for (a warning says so).
 */
export function ValueView({ module, format }: { module: ModuleInstance; format: (value: number) => string }) {
  // The module's number in the loaded patch, from 1; 0 while it has none. In a Block it
  // goes by the id it has in the flattened patch.
  const id = useEditor((s) => flatId(s.path, module.id));
  const number = usePreview((s) => s.scopes[id] ?? 0);
  const running = usePreview((s) => s.engine.kind === "ready");
  // undefined: nothing read yet; null: what came was not a finite number, which JSON
  // cannot carry.
  const [value, setValue] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    setValue(undefined);
    if (!running || !number) return;
    let stopped = false;
    let waiting = false;
    const timer = setInterval(() => {
      if (waiting) return;
      waiting = true;
      engine
        .scope(number - 1, 1, 1, false)
        .then((pictures) => {
          // One column of one sample: its lowest and highest are that sample.
          const column = pictures[0];
          if (!stopped && column && column.length > 0) setValue(column[1]);
        })
        .catch(() => {})
        .finally(() => (waiting = false));
    }, READ_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [number, running]);

  const text = value === undefined || !running || !number ? "—" : value === null ? "∞ or NaN" : format(value);
  return <span className="tile-reading">{text}</span>;
}
