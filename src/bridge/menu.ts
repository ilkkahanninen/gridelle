import { isTauri } from "@tauri-apps/api/core";
import { Menu, MenuItem, PredefinedMenuItem, Submenu } from "@tauri-apps/api/menu";
import { groupsOf } from "../core/model/area";
import { blockProblem } from "../core/model/block";
import * as ops from "../core/model/ops";
import { runCommand, type Command } from "../state/commands";
import { useEditor, viewOf } from "../state/store";
import { isTextField } from "../ui/textField";

/**
 * The desktop app's menu bar. Its items run the same commands as the keyboard shortcuts
 * (`state/commands.ts`), which keep working without it, as in a plain browser.
 *
 * Cut, Copy and Paste are the system's own, so that they work on the text in a field (a
 * page may not paste by itself); on the patch the page answers the copy, cut and paste they
 * bring (`App.tsx`). Undo, Redo and Select All are the editor's: on the patch, or on the
 * text when a text field has the focus.
 */
export function installMenu(): Promise<void> {
  // Once: React runs a start-up effect twice in development.
  installed ??= isTauri() ? build() : Promise.resolve();
  return installed;
}

let installed: Promise<void> | null = null;

async function build(): Promise<void> {
  const item = (text: string, command: Command, accelerator?: string, enabled = true) =>
    MenuItem.new({ text, accelerator, enabled, action: () => runCommand(command, "menu") });
  // In a text field, the field's own undo and select-all.
  const textOr = (text: string, command: Command, field: string, accelerator: string) =>
    MenuItem.new({
      text,
      accelerator,
      action: () => (isTextField(document.activeElement) ? document.execCommand(field) : runCommand(command, "menu")),
    });
  const separator = () => PredefinedMenuItem.new({ item: "Separator" });

  const duplicate = await item("Duplicate", "duplicate", "CmdOrCtrl+D", false);
  const remove = await item("Delete", "delete", undefined, false);
  const group = await item("Put in Unison Group", "group", "CmdOrCtrl+G", false);
  const ungroup = await item("Ungroup", "ungroup", "CmdOrCtrl+Shift+G", false);
  const bypass = await item("Bypass", "bypass", "CmdOrCtrl+B", false);
  const make = await item("Make Block", "makeBlock", "CmdOrCtrl+Alt+G", false);
  const unpack = await item("Unpack Block", "unpackBlock", "CmdOrCtrl+Alt+Shift+G", false);
  const open = await item("Open Block", "openBlock", "CmdOrCtrl+Down", false);
  const close = await item("Close Block", "closeBlock", "CmdOrCtrl+Up", false);

  const menu = await Menu.new({
    items: [
      await Submenu.new({
        text: "Gridelle",
        items: [
          await PredefinedMenuItem.new({ item: { About: null } }),
          await separator(),
          await PredefinedMenuItem.new({ item: "Services" }),
          await separator(),
          await PredefinedMenuItem.new({ item: "Hide" }),
          await PredefinedMenuItem.new({ item: "HideOthers" }),
          await PredefinedMenuItem.new({ item: "ShowAll" }),
          await separator(),
          await PredefinedMenuItem.new({ item: "Quit" }),
        ],
      }),
      await Submenu.new({
        text: "File",
        items: [
          await item("New Patch", "new", "CmdOrCtrl+N"),
          await item("Open…", "open", "CmdOrCtrl+O"),
          await item("Save", "save", "CmdOrCtrl+S"),
          await separator(),
          await item("Export…", "export", "CmdOrCtrl+E"),
          await item("Send to Organelle", "send", "CmdOrCtrl+Shift+E"),
          await separator(),
          await PredefinedMenuItem.new({ item: "CloseWindow" }),
        ],
      }),
      await Submenu.new({
        text: "Edit",
        items: [
          await textOr("Undo", "undo", "undo", "CmdOrCtrl+Z"),
          await textOr("Redo", "redo", "redo", "CmdOrCtrl+Shift+Z"),
          await separator(),
          await PredefinedMenuItem.new({ item: "Cut" }),
          await PredefinedMenuItem.new({ item: "Copy" }),
          await PredefinedMenuItem.new({ item: "Paste" }),
          duplicate,
          remove,
          bypass,
          await textOr("Select All", "selectAll", "selectAll", "CmdOrCtrl+A"),
          await item("Find Module…", "find", "CmdOrCtrl+F"),
          await separator(),
          group,
          ungroup,
          await separator(),
          make,
          unpack,
          open,
          close,
        ],
      }),
      await Submenu.new({ text: "View", items: [await PredefinedMenuItem.new({ item: "Fullscreen" })] }),
      await Submenu.new({
        text: "Window",
        items: [await PredefinedMenuItem.new({ item: "Minimize" }), await PredefinedMenuItem.new({ item: "Maximize" })],
      }),
    ],
  });
  await menu.setAsAppMenu();

  // What applies to the selection is greyed out without one, and grouping where it cannot be done.
  let shown = { any: false, modules: false, groupable: false, grouped: false, block: false, inside: false, blockable: false };
  const update = () => {
    const state = useEditor.getState();
    const { selection, selectedPort, path } = state;
    const doc = viewOf(state);
    const [one] = selection;
    const now = {
      any: selection.size > 0 || !!selectedPort,
      modules: doc.modules.some((m) => selection.has(m.id)),
      groupable: ops.wrapProblem(doc, selection) === null,
      grouped: groupsOf(doc).some((g) => selection.has(g.id)),
      block: selection.size === 1 && doc.modules.some((m) => m.id === one && m.block),
      inside: path.length > 0,
      blockable: blockProblem(doc, selection) === null,
    };
    if (now.blockable !== shown.blockable) void make.setEnabled(now.blockable);
    if (now.block !== shown.block) void unpack.setEnabled(now.block);
    if (now.block !== shown.block) void open.setEnabled(now.block);
    if (now.inside !== shown.inside) void close.setEnabled(now.inside);
    if (now.any !== shown.any) {
      void duplicate.setEnabled(now.any);
      void remove.setEnabled(now.any);
    }
    if (now.modules !== shown.modules) void bypass.setEnabled(now.modules);
    if (now.groupable !== shown.groupable) void group.setEnabled(now.groupable);
    if (now.grouped !== shown.grouped) void ungroup.setEnabled(now.grouped);
    shown = now;
  };
  update();
  useEditor.subscribe(update);
}
