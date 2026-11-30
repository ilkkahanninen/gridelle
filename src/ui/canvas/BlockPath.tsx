import { Fragment } from "react";
import { blockAt } from "../../core/model/block";
import { closeBlock } from "../../state/blocks";
import { useEditor } from "../../state/store";

/**
 * Where the grid is while a Block is open: the patch, and each Block from the top down to
 * the one shown. A click on one goes back out to it; Esc or ⌘↑ goes out by one.
 */
export function BlockPath() {
  const doc = useEditor((s) => s.doc);
  const path = useEditor((s) => s.path);
  if (path.length === 0) return null;
  const names = path.map((_, i) => blockAt(doc, path.slice(0, i + 1))?.name ?? "Block");
  return (
    <nav className="block-path" aria-label="Open Block" onPointerDown={(e) => e.stopPropagation()}>
      <button type="button" onClick={() => closeBlock(0)} title="Back out to the patch">
        Patch
      </button>
      {names.map((name, i) => (
        <Fragment key={i}>
          <span className="block-path-step">›</span>
          {i < names.length - 1 ? (
            <button type="button" onClick={() => closeBlock(i + 1)} title={`Back out to ${name}`}>
              {name}
            </button>
          ) : (
            <span className="block-path-here">{name}</span>
          )}
        </Fragment>
      ))}
    </nav>
  );
}
