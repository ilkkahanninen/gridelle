import * as ops from "../../core/model/ops";
import { blockDef } from "../../core/modules/block";
import { libraryEntry } from "../../state/library";
import { getModuleDef } from "../../core/modules/registry";
import { useEditor, viewOf } from "../../state/store";
import { useUi } from "../../state/ui";
import { cellCentredOn } from "./geometry";

/** Add a module near the middle of the view, or as near as there is room: a card clicked, or what a search found first. */
export function addNearCentre(type: string): void {
  const editor = useEditor.getState();
  const { view, viewport } = useUi.getState();
  const centre = {
    x: (viewport.width / 2 - view.panX) / view.zoom,
    y: (viewport.height / 2 - view.panY) / view.zoom,
  };
  // A Block of the library: a copy, as near as there is room.
  const library = libraryEntry(type);
  if (library) {
    editor.paste({ modules: [library.module], cables: [] }, cellCentredOn(centre, blockDef(library.module)));
    return;
  }
  const def = getModuleDef(type);
  if (!def) return;
  const id = editor.addModule(type, ops.findFreeCell(viewOf(editor), type, cellCentredOn(centre, def)));
  // A new comment is there to be written in.
  if (id && def.comment) useUi.setState({ editingComment: id });
}
