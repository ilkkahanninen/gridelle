import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Caret } from "./Caret";
import { groupHolding, isGroup, isHeading, isOption, nextRow, startRow, type MenuGroup, type MenuItem, type MenuOption } from "./menuModel";
import "./Select.css";

/** Room kept between a list and the edges of the window. */
const EDGE = 8;
/** How long the pointer rests on a row before a group's submenu opens, or closes again. */
const HOVER_MS = 120;

interface Place {
  left: number;
  top: number;
  maxHeight: number;
}

/**
 * Below `anchor`, or above it when there is more room there (the dock is at the bottom of
 * the window, so most lists open upwards), kept in the window, scrolling what does not fit.
 */
function under(anchor: DOMRect, height: number, width: number): Place {
  const below = window.innerHeight - anchor.bottom - EDGE;
  const above = anchor.top - EDGE;
  const left = Math.max(EDGE, Math.min(anchor.left, window.innerWidth - EDGE - width));
  if (height <= below || below >= above) return { left, top: anchor.bottom + 2, maxHeight: below - 2 };
  const maxHeight = above - 2;
  return { left, top: anchor.top - 2 - Math.min(height, maxHeight), maxHeight };
}

/** Beside a group's row: to its right, or to its left where the window ends, level with it as far as it fits. */
function beside(row: DOMRect, height: number, width: number): Place {
  const left = row.right - 2 + width <= window.innerWidth - EDGE ? row.right - 2 : Math.max(EDGE, row.left + 2 - width);
  const maxHeight = window.innerHeight - 2 * EDGE;
  const top = Math.max(EDGE, Math.min(row.top - 5, window.innerHeight - EDGE - Math.min(height, maxHeight)));
  return { left, top, maxHeight };
}

const style = (place: Place | null, minWidth?: number) =>
  place ? { left: place.left, top: place.top, maxHeight: place.maxHeight, minWidth } : { left: 0, top: 0, minWidth, visibility: "hidden" as const };

/**
 * The list of a dropdown, open: its options, and its groups as rows that open a submenu
 * (on a rest of the pointer, a click, or →). What is chosen, `marks`, is marked, and so is
 * the group it is in. It is put at the end of the page, out of the panes that would clip
 * it, under or over `anchor`; a press anywhere else but on `trigger` closes it. While it is
 * open it has the keys: ↑ ↓ move, → and Enter open a group, ← leaves one, Enter chooses,
 * Esc and Tab close. `onClose(true)` is to give the keys back to the trigger.
 */
export function Menu({
  anchor,
  trigger,
  items,
  marks,
  label,
  onChoose,
  onClose,
}: {
  anchor: HTMLElement;
  trigger: HTMLElement | null;
  items: readonly MenuItem[];
  marks: readonly string[];
  label?: string;
  onChoose: (value: string) => void;
  onClose: (refocus: boolean) => void;
}) {
  const [active, setActive] = useState(() => startRow(items, marks));
  const [open, setOpen] = useState<number | null>(null);
  const [subActive, setSubActive] = useState(-1);
  // Whether the keys move in the open group's submenu rather than in the list.
  const [inSub, setInSub] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const [subPlace, setSubPlace] = useState<Place | null>(null);
  const [minWidth] = useState(() => anchor.getBoundingClientRect().width);
  const list = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const subRows = useRef<(HTMLDivElement | null)[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const holding = groupHolding(items, marks);
  const group = open !== null && isGroup(items[open]) ? (items[open] as MenuGroup) : null;

  // Measured as it is, unseen, then placed; then it takes the keys (an unseen list cannot).
  useLayoutEffect(() => {
    const element = list.current;
    if (element) setPlace(under(anchor.getBoundingClientRect(), element.scrollHeight + 2, element.offsetWidth));
  }, [anchor]);
  const placed = place !== null;
  useLayoutEffect(() => {
    if (placed) list.current?.focus({ preventScroll: true });
  }, [placed]);
  useLayoutEffect(() => {
    const row = open === null ? null : rows.current[open];
    const element = sub.current;
    setSubPlace(row && element ? beside(row.getBoundingClientRect(), element.scrollHeight + 2, element.offsetWidth) : null);
  }, [open]);
  // The row the keys are on stays in view. (A block, not an arrow's value: scrollIntoView
  // gives a promise in some browsers, which React would take for a clean-up.)
  useEffect(() => {
    rows.current[active]?.scrollIntoView({ block: "nearest" });
  }, [active, place]);
  useEffect(() => {
    subRows.current[subActive]?.scrollIntoView({ block: "nearest" });
  }, [subActive, subPlace]);

  useEffect(() => {
    const press = (event: PointerEvent) => {
      const target = event.target as Node;
      if (list.current?.contains(target) || sub.current?.contains(target) || trigger?.contains(target)) return;
      onClose(false);
    };
    const away = () => onClose(false);
    document.addEventListener("pointerdown", press, true);
    window.addEventListener("blur", away);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      window.removeEventListener("blur", away);
      window.removeEventListener("resize", away);
      window.clearTimeout(timer.current);
    };
  }, [trigger, onClose]);

  const later = (then: () => void) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(then, HOVER_MS);
  };
  const openGroup = (index: number, byKeys: boolean) => {
    window.clearTimeout(timer.current);
    setOpen(index);
    setSubActive(byKeys ? startRow((items[index] as MenuGroup).options, marks) : -1);
    setInSub(byKeys);
  };
  const closeGroup = () => {
    setOpen(null);
    setSubActive(-1);
    setInSub(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // None of the keys plays a note or edits the patch while the list is open.
    event.stopPropagation();
    const here: readonly MenuItem[] = inSub && group ? group.options : items;
    const at = inSub ? subActive : active;
    const move = (to: number) => (inSub ? setSubActive(to) : setActive(to));
    const row = here[at];
    switch (event.key) {
      case "ArrowDown":
        move(nextRow(here, at, 1));
        break;
      case "ArrowUp":
        move(nextRow(here, at, -1));
        break;
      case "Home":
        move(nextRow(here, -1, 1));
        break;
      case "End":
        move(nextRow(here, here.length, -1));
        break;
      case "ArrowRight":
        if (!inSub && row && isGroup(row)) openGroup(at, true);
        break;
      case "ArrowLeft":
        if (inSub) closeGroup();
        break;
      case "Enter":
      case " ":
        if (row && isGroup(row)) openGroup(at, true);
        else if (row && isOption(row) && !row.disabled) onChoose(row.value);
        break;
      case "Escape":
        if (inSub) closeGroup();
        else onClose(true);
        break;
      case "Tab":
        onClose(true);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const optionRow = (option: MenuOption, index: number, inGroup: boolean) => {
    const classes = ["menu-row"];
    if (index === (inGroup ? subActive : active)) classes.push("menu-row-active");
    if (marks.includes(option.value)) classes.push("menu-row-current");
    if (option.disabled) classes.push("menu-row-disabled");
    return (
      <div
        key={option.value}
        ref={(element) => {
          (inGroup ? subRows : rows).current[index] = element;
        }}
        className={classes.join(" ")}
        role="option"
        aria-selected={marks.includes(option.value)}
        aria-disabled={option.disabled || undefined}
        onPointerEnter={() => {
          if (inGroup) {
            window.clearTimeout(timer.current);
            setSubActive(index);
          } else {
            setActive(index);
            if (open !== null) later(closeGroup);
          }
        }}
        onClick={() => !option.disabled && onChoose(option.value)}
      >
        <span className="menu-label">{option.label}</span>
        {option.note && <span className="menu-note">{option.note}</span>}
      </div>
    );
  };

  const groupRow = (item: MenuGroup, index: number) => {
    const classes = ["menu-row", "menu-group"];
    if (index === active || index === open) classes.push("menu-row-active");
    if (item === holding) classes.push("menu-row-current");
    return (
      <div
        key={`group-${item.label}`}
        ref={(element) => {
          rows.current[index] = element;
        }}
        className={classes.join(" ")}
        role="option"
        aria-selected={item === holding}
        aria-haspopup="listbox"
        aria-expanded={index === open}
        onPointerEnter={() => {
          setActive(index);
          if (index === open) window.clearTimeout(timer.current);
          else later(() => openGroup(index, false));
        }}
        onClick={() => openGroup(index, false)}
      >
        <span className="menu-label">{item.label}</span>
        <Caret to="right" />
      </div>
    );
  };

  return createPortal(
    <>
      <div
        ref={list}
        className="menu"
        role="listbox"
        aria-label={label}
        tabIndex={-1}
        style={style(place, minWidth)}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => event.stopPropagation()}
      >
        {items.map((item, index) =>
          isHeading(item) ? (
            <div key={`heading-${index}`} className="menu-heading" role="presentation">
              {item.heading}
            </div>
          ) : isGroup(item) ? (
            groupRow(item, index)
          ) : (
            optionRow(item, index, false)
          ),
        )}
      </div>
      {group && (
        <div
          ref={sub}
          className="menu menu-sub"
          role="listbox"
          aria-label={group.label}
          style={style(subPlace)}
          onPointerEnter={() => window.clearTimeout(timer.current)}
        >
          {group.options.map((option, index) => optionRow(option, index, true))}
        </div>
      )}
    </>,
    document.body,
  );
}
