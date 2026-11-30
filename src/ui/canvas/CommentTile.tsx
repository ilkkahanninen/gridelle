import { useEffect, useRef, type CSSProperties } from "react";
import { COMMENT_FONT, COMMENT_LINE, COMMENT_PAD_X, COMMENT_PAD_Y, MAX_COMMENT, commentLayout } from "../../core/model/comment";
import * as ops from "../../core/model/ops";
import type { ModuleInstance } from "../../core/model/types";
import type { ModuleDef } from "../../core/modules/types";
import { useEditor } from "../../state/store";
import { useUi } from "../../state/ui";
import { tileRect } from "./geometry";

/** The text's metrics, from `model/comment.ts`, which sizes the tile by them. */
const TEXT: CSSProperties = {
  fontSize: COMMENT_FONT,
  lineHeight: `${COMMENT_LINE}px`,
  padding: `${COMMENT_PAD_Y}px ${COMMENT_PAD_X}px`,
};

interface Props {
  module: ModuleInstance;
  def: ModuleDef;
  selected: boolean;
  offset: { x: number; y: number } | null;
  blocked: boolean;
  onTilePointerDown(e: React.PointerEvent, id: string): void;
}

/**
 * A comment on the grid (`ModuleDef.comment`): its text as `commentLayout` lays it out,
 * which is also what sized the tile. A double-click opens it for writing in place.
 */
export function CommentTile({ module, def, selected, offset, blocked, onTilePointerDown }: Props) {
  const editing = useUi((s) => s.editingComment === module.id);
  const rect = tileRect(module, def);
  const classes = ["tile", "tile-comment", `category-${def.category}`];
  if (selected) classes.push("tile-selected");
  if (offset) classes.push("tile-dragging");
  if (blocked) classes.push("tile-blocked");
  return (
    <div
      className={classes.join(" ")}
      style={{
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        transform: offset ? `translate(${offset.x}px, ${offset.y}px)` : undefined,
      }}
      data-module={module.id}
      onPointerDown={(e) => onTilePointerDown(e, module.id)}
      onDoubleClick={() => useUi.setState({ editingComment: module.id })}
    >
      {editing ? (
        <CommentEditor module={module} />
      ) : (
        <div className="comment-text" style={TEXT}>
          {module.text ? commentLayout(module.text).lines.join("\n") : <span className="comment-empty">Double-click to write</span>}
        </div>
      )}
    </div>
  );
}

/** The comment's text to write in, over its tile. Leaving it, or Escape, ends the writing. */
function CommentEditor({ module }: { module: ModuleInstance }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // Only the focus: React runs this twice in development, and anything undone in a cleanup
  // here would end the writing as soon as it began. A comment that goes away is let go of by
  // the grid (`GridCanvas`).
  useEffect(() => {
    const field = ref.current;
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  }, []);
  return (
    <textarea
      ref={ref}
      className="comment-editor"
      style={TEXT}
      value={module.text ?? ""}
      maxLength={MAX_COMMENT}
      spellCheck={false}
      aria-label="Comment"
      // The grid would take a press here for a drag or a marquee.
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onChange={(e) => useEditor.getState().applyView((doc) => ops.setCommentText(doc, module.id, e.target.value), `comment:${module.id}`)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={() => useUi.setState((s) => (s.editingComment === module.id ? { editingComment: null } : s))}
    />
  );
}
