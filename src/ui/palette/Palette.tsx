import { useMemo, useState } from "react";
import { BROWSER_ORDER, CATEGORY_NAMES } from "../../core/modules/categories";
import { moduleDefs } from "../../core/modules/registry";
import { searchModules } from "../../core/modules/search";
import { visiblePairs } from "../../core/modules/shape";
import type { Category, ModuleDef, PortDef } from "../../core/modules/types";
import { blockDef } from "../../core/modules/block";
import { deleteFromLibrary, LIBRARY_PREFIX, useLibrary, type LibraryEntry } from "../../state/library";
import { MODULE_SEARCH_ID, useUi } from "../../state/ui";
import { addNearCentre } from "../canvas/addNearCentre";
import { GLYPHS } from "./glyphs";
import "./Palette.css";

/** The categories that have modules, in the order of the selector, each with its modules. */
const GROUPS = (Object.keys(CATEGORY_NAMES) as Category[])
  .map((category) => ({
    category,
    defs: moduleDefs.filter((def) => def.category === category).sort((a, b) => BROWSER_ORDER.indexOf(a.type) - BROWSER_ORDER.indexOf(b.type)),
  }))
  .filter((group) => group.defs.length > 0);

/** The inputs a module has when it lands on the grid: a mixer starts with one. */
const freshInputs = (def: ModuleDef) =>
  def.growsWithInputs ? def.inputs.slice(0, visiblePairs(def, { id: "" }, [])) : def.inputs;

const describe = (def: ModuleDef) => {
  const ins = freshInputs(def).map((p) => p.label).join(", ") || "none";
  const outs = def.outputs.map((p) => p.label).join(", ") || "none";
  return `${def.name}. Inputs: ${ins}. Outputs: ${outs}. Drag onto the grid, or click to add.`;
};

function Ports({ ports, side }: { ports: PortDef[]; side: "in" | "out" }) {
  return (
    <span className={`palette-ports palette-ports-${side}`}>
      {ports.map((port) => (
        <span key={port.id} className={`palette-port hint-${port.hint}`} />
      ))}
    </span>
  );
}

/** A module in the browser: a small tile with its ports and picture, and its name below. */
function ModuleCard({ def, active }: { def: ModuleDef; active: boolean }) {
  return (
    <button
      className={`palette-item category-${def.category}${active ? " palette-item-active" : ""}`}
      title={describe(def)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        useUi.setState({ placing: def.type });
      }}
    >
      <span className="palette-card">
        <Ports ports={freshInputs(def)} side="in" />
        <svg className="palette-glyph" viewBox="0 0 28 20" aria-hidden="true">
          <path d={GLYPHS[def.type] ?? ""} />
        </svg>
        <Ports ports={def.outputs} side="out" />
      </span>
      <span className="palette-name">{def.name}</span>
    </button>
  );
}

/** A Block of the library: a card like a module's, dropped as a copy, with a button to delete it. */
function LibraryCard({ entry, active }: { entry: LibraryEntry; active: boolean }) {
  const def = blockDef(entry.module);
  return (
    <span className="palette-library">
      <button
        className={`palette-item category-utility${active ? " palette-item-active" : ""}`}
        title={`${describe({ ...def, name: entry.name })}`}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          useUi.setState({ placing: LIBRARY_PREFIX + entry.path });
        }}
      >
        <span className="palette-card">
          <Ports ports={def.inputs} side="in" />
          <svg className="palette-glyph" viewBox="0 0 28 20" aria-hidden="true">
            <path d={GLYPHS.block} />
          </svg>
          <Ports ports={def.outputs} side="out" />
        </span>
        <span className="palette-name">{entry.name}</span>
      </button>
      <button type="button" className="palette-library-delete" aria-label={`Delete ${entry.name} from the library`} title="Delete from the library" onClick={() => void deleteFromLibrary(entry)}>
        ×
      </button>
    </span>
  );
}

/** The browser's group of the library's Blocks, after the kinds of module. */
const LIBRARY = "library";

/**
 * The module browser, a strip above the grid: pick a kind of module on the left, or search
 * for one (⌘F), then press and drag one onto the grid, or click it to drop it near the
 * centre. Enter in the search adds what it found first, there.
 */
export function Palette() {
  const placing = useUi((s) => s.placing);
  const library = useLibrary((s) => s.blocks);
  const [category, setCategory] = useState<Category | typeof LIBRARY>("source");
  const [query, setQuery] = useState("");
  const found = useMemo(() => searchModules(query), [query]);
  const searching = query.trim() !== "";
  const inLibrary = !searching && category === LIBRARY;
  const group = GROUPS.find((g) => g.category === category) ?? GROUPS[0];
  const shown = searching ? found : inLibrary ? [] : group.defs;

  return (
    <nav className="palette" aria-label="Modules">
      <div className="palette-search">
        <input
          id={MODULE_SEARCH_ID}
          type="search"
          value={query}
          placeholder="Search"
          aria-label="Search modules"
          title="Search modules (⌘F). Enter adds the first, Escape clears."
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && found.length > 0) {
              addNearCentre(found[0].type);
            } else if (e.key !== "Escape") {
              return;
            }
            // Done: the computer's keys play notes again.
            setQuery("");
            e.currentTarget.blur();
          }}
        />
      </div>
      <div className="palette-categories" role="group" aria-label="Kind of module">
        {GROUPS.map((g) => (
          <button
            key={g.category}
            className={`palette-category category-${g.category}${!searching && !inLibrary && g === group ? " palette-category-selected" : ""}`}
            aria-pressed={!searching && !inLibrary && g === group}
            onClick={() => {
              setCategory(g.category);
              setQuery("");
            }}
          >
            <span className="palette-swatch" />
            {CATEGORY_NAMES[g.category]}
          </button>
        ))}
        <button
          className={`palette-category category-library${inLibrary ? " palette-category-selected" : ""}`}
          aria-pressed={inLibrary}
          title="Blocks saved in the library, for any patch"
          onClick={() => {
            setCategory(LIBRARY);
            setQuery("");
          }}
        >
          <span className="palette-swatch" />
          Blocks
        </button>
      </div>
      <div
        className="palette-modules"
        // A mouse wheel only turns one way; let it move the row sideways.
        onWheel={(e) => {
          if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {shown.map((def) => (
          <ModuleCard key={def.type} def={def} active={placing === def.type} />
        ))}
        {inLibrary &&
          library.map((entry) => <LibraryCard key={entry.path} entry={entry} active={placing === LIBRARY_PREFIX + entry.path} />)}
        {inLibrary && library.length === 0 && (
          <p className="palette-none">No Blocks in the library yet: select a Block and press Save to library in the settings pane.</p>
        )}
        {searching && found.length === 0 && <p className="palette-none">No module matches “{query.trim()}”.</p>}
      </div>
    </nav>
  );
}
