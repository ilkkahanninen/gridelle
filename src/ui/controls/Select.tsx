import { useCallback, useRef, useState } from "react";
import { Caret } from "./Caret";
import { Menu } from "./Menu";
import { choosable, labelOf, stepValue, type MenuItem } from "./menuModel";
import "./Select.css";

/**
 * The editor's dropdown: what is chosen, which opens its list (`Menu`, with a group as a
 * submenu), and a step back and forward either side, round from the end to the start. The
 * arrows step through `order`, or through the list as shown when there is none, from
 * `from`, or from `value` when it says nothing: a Wavetable oscillator's slot that holds
 * one of the editor's wavetables steps from that wavetable. The list marks `from` too.
 */
export function Select({
  value,
  items,
  onChange,
  order,
  from,
  id,
  label,
  title,
  className,
}: {
  value: string;
  items: readonly MenuItem[];
  onChange: (value: string) => void;
  order?: readonly string[];
  from?: string;
  id?: string;
  /** The name the control goes by where no visible label names it. */
  label?: string;
  title?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const steps = order ?? choosable(items);
  const start = from ?? value;
  const stuck = steps.length === 0 || (steps.length === 1 && steps[0] === start);
  const step = (by: 1 | -1) => {
    const next = stepValue(steps, start, by);
    if (next !== undefined && next !== start) onChange(next);
  };
  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  }, []);
  const marks = from !== undefined && from !== value ? [value, from] : [value];

  return (
    <div ref={setStrip} className={className ? `select ${className}` : "select"} title={title}>
      <button type="button" className="select-step" aria-label="Previous" title="Previous" disabled={stuck} onClick={() => step(-1)}>
        <Caret to="left" />
      </button>
      <button
        ref={button}
        type="button"
        id={id}
        className="select-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((was) => !was)}
        onKeyDown={(event) => {
          // ↓ or ↑ opens the list, as on the system's own.
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
      >
        <span>{labelOf(items, value) ?? ""}</span>
        <Caret to="down" />
      </button>
      <button type="button" className="select-step" aria-label="Next" title="Next" disabled={stuck} onClick={() => step(1)}>
        <Caret to="right" />
      </button>
      {open && strip && (
        <Menu
          anchor={strip}
          trigger={button.current}
          items={items}
          marks={marks}
          label={label}
          onChoose={(chosen) => {
            close(true);
            if (chosen !== value) onChange(chosen);
          }}
          onClose={close}
        />
      )}
    </div>
  );
}
