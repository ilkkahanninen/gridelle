/**
 * Opening and closing Blocks on the grid: the store keeps which is open (`useEditor.path`),
 * and this keeps the view, fitted round a Block's frame when it opens and back where it was
 * outside when it closes.
 */

import { blockAt } from "../core/model/block";
import type { ModuleId } from "../core/model/types";
import { CELL, MIN_ZOOM } from "../ui/canvas/geometry";
import { useEditor } from "./store";
import { useUi } from "./ui";

/** Room kept round a frame fitted into view, in screen pixels. */
const MARGIN = 60;

/** Show a Block's insides, one in what is shown now, fitted into view. */
export function openBlock(id: ModuleId): void {
  const editor = useEditor.getState();
  const before = editor.path;
  editor.openBlock(id);
  const { doc, path } = useEditor.getState();
  if (path === before) return;
  const frame = blockAt(doc, path)!.block!.frame;
  const { view, viewport } = useUi.getState();
  const [width, height] = [frame.width * CELL, frame.height * CELL];
  const zoom = Math.max(MIN_ZOOM, Math.min(1, (viewport.width - 2 * MARGIN) / width, (viewport.height - 2 * MARGIN) / height));
  useUi.setState({
    outerViews: [...useUi.getState().outerViews.slice(0, before.length), view],
    view: {
      zoom,
      panX: (viewport.width - width * zoom) / 2 - frame.x * CELL * zoom,
      panY: (viewport.height - height * zoom) / 2 - frame.y * CELL * zoom,
    },
  });
}

/** Go back out to `depth` Blocks deep (0, the patch), or one out, with the view there as it was. */
export function closeBlock(depth?: number): void {
  const { path } = useEditor.getState();
  if (path.length === 0) return;
  const to = Math.max(0, Math.min(depth ?? path.length - 1, path.length - 1));
  useEditor.getState().closeBlock(to);
  const views = useUi.getState().outerViews;
  useUi.setState({ outerViews: views.slice(0, to), ...(views[to] ? { view: views[to] } : {}) });
}
