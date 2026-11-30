import * as ops from "../../core/model/ops";
import { getModuleDef } from "../../core/modules/registry";
import { useEditor } from "../../state/store";
import { useUi } from "../../state/ui";
import { cellCentredOn } from "./geometry";

/** Add a module near the middle of the view, or as near as there is room: a card clicked, or what a search found first. */
export function addNearCentre(type: string): void {
  const def = getModuleDef(type);
  if (!def) return;
  const editor = useEditor.getState();
  const { view, viewport } = useUi.getState();
  const centre = {
    x: (viewport.width / 2 - view.panX) / view.zoom,
    y: (viewport.height / 2 - view.panY) / view.zoom,
  };
  const id = editor.addModule(type, ops.findFreeCell(editor.doc, type, cellCentredOn(centre, def)));
  // A new comment is there to be written in.
  if (id && def.comment) useUi.setState({ editingComment: id });
}
