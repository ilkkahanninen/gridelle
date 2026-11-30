import { create } from "zustand";
import { basicSynth } from "../core/fixtures";
import { blockDocument, makeBlock, removeBlockPort, unpackBlock, validPath, withBlockDocument, type BlockPath } from "../core/model/block";
import * as ops from "../core/model/ops";
import type { Cable, ModuleId, PatchDocument } from "../core/model/types";

const HISTORY_LIMIT = 200;
/** Edits with the same coalesce key closer together than this become one undo step. */
const COALESCE_MS = 1000;

type Edit = (doc: PatchDocument) => PatchDocument;

interface EditorState {
  doc: PatchDocument;
  past: PatchDocument[];
  future: PatchDocument[];
  coalesce: { key: string; at: number } | null;

  /**
   * The Blocks open, from the top down (`model/block.ts`): the grid shows the last one's
   * insides, its view document (`viewOf`). Empty for the patch itself.
   */
  path: BlockPath;

  /** Selected modules and unison groups of what the grid shows. */
  selection: ReadonlySet<ModuleId>;
  selectedCable: Cable | null;
  /** A port of the open Block, on a shelf of its frame, selected for its settings. */
  selectedPort: string | null;

  /** Where the patch was last saved or opened from. */
  filePath: string | null;
  /** The document as last saved; differs from `doc` when there are unsaved changes. */
  savedDoc: PatchDocument;

  /**
   * Apply an edit as an undo step. Pass `coalesceKey` for continuous gestures
   * (a knob drag) so the whole gesture undoes at once.
   */
  apply(edit: Edit, coalesceKey?: string): void;
  /**
   * Apply an edit to what the grid shows: the patch, or the open Block's insides, which go
   * back into the Block. The same as `apply` at the top.
   */
  applyView(edit: Edit, coalesceKey?: string): void;
  /** Apply an edit to the level `path` leads to: the patch, or a Block's insides. */
  applyAt(path: BlockPath, edit: Edit, coalesceKey?: string): void;
  undo(): void;
  redo(): void;

  select(ids: Iterable<ModuleId>, additive?: boolean): void;
  toggleSelected(id: ModuleId): void;
  selectCable(cable: Cable | null): void;
  selectPort(port: string | null): void;
  clearSelection(): void;

  /** Show a Block's insides on the grid: one in what is shown now. */
  openBlock(id: ModuleId): void;
  /** Go back out to the Block `depth` deep (0, the patch), selecting the Block left. */
  closeBlock(depth?: number): void;

  addModule(type: string, at: ops.Cell): ModuleId | null;
  /** Add a module cabled to a port (`ops.planPortDrop`). `null` if there was nothing to cable. */
  addModuleAtPort(type: string, target: ops.PortTarget): ModuleId | null;
  deleteSelection(): void;
  /** Put a clip's modules in near a cell (`ops.pasteModules`) and select them. Returns their ids. */
  paste(clip: ops.Clip, near: ops.Cell): ModuleId[];
  /** Copy the selected modules to right below themselves, and select the copies. Returns their ids. */
  duplicateSelection(): ModuleId[];
  /** Put the selected modules in a new unison group (`ops.wrapInGroup`) and select it. Returns its id. */
  wrapSelection(): ModuleId | null;
  /** Take away the selected unison groups, keeping what is in them (`ops.ungroup`), and select that. */
  ungroupSelection(): ModuleId[];
  /** Bypass the selected modules, or bring them back if all of them are bypassed (`ops.toggleBypass`). */
  bypassSelection(): void;
  /** Put the selected modules in a new Block (`makeBlock`) and select it. Returns its id. */
  blockSelection(): ModuleId | null;
  /** Put the selected Block's insides back in its place (`unpackBlock`) and select them. */
  unpackSelection(): ModuleId[];

  /** Replace the document (New, Open). Clears history and selection. */
  load(doc: PatchDocument, filePath: string | null): void;
  markSaved(filePath: string): void;
}

export const useEditor = create<EditorState>((set, get) => ({
  doc: basicSynth,
  past: [],
  future: [],
  coalesce: null,
  path: [],
  selection: new Set(),
  selectedCable: null,
  selectedPort: null,
  filePath: null,
  savedDoc: basicSynth,

  apply(edit, coalesceKey) {
    const { doc, past, coalesce } = get();
    const next = edit(doc);
    if (next === doc) return;
    const now = Date.now();
    const merge = !!coalesceKey && coalesce?.key === coalesceKey && now - coalesce.at < COALESCE_MS;
    set({
      doc: next,
      past: merge ? past : [...past.slice(-(HISTORY_LIMIT - 1)), doc],
      future: [],
      coalesce: coalesceKey ? { key: coalesceKey, at: now } : null,
    });
  },

  applyView(edit, coalesceKey) {
    get().applyAt(get().path, edit, coalesceKey);
  },

  applyAt(path, edit, coalesceKey) {
    const { apply } = get();
    if (path.length === 0) return apply(edit, coalesceKey);
    apply((doc) => {
      const view = blockDocument(doc, path);
      return view ? withBlockDocument(doc, path, edit(view)) : doc;
    }, coalesceKey);
  },

  undo() {
    const { doc, past, future } = get();
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    set({ doc: previous, past: past.slice(0, -1), future: [doc, ...future], coalesce: null, ...prune(previous, get()) });
  },

  redo() {
    const { doc, past, future } = get();
    if (future.length === 0) return;
    const [next, ...rest] = future;
    set({ doc: next, past: [...past, doc], future: rest, coalesce: null, ...prune(next, get()) });
  },

  select(ids, additive = false) {
    const next = new Set(additive ? get().selection : []);
    for (const id of ids) next.add(id);
    set({ selection: next, selectedCable: null, selectedPort: null });
  },

  toggleSelected(id) {
    const next = new Set(get().selection);
    if (!next.delete(id)) next.add(id);
    set({ selection: next, selectedCable: null, selectedPort: null });
  },

  selectCable(cable) {
    set({ selectedCable: cable, selection: new Set(), selectedPort: null });
  },

  selectPort(port) {
    set({ selectedPort: port, selection: new Set(), selectedCable: null });
  },

  clearSelection() {
    const { selection, selectedCable, selectedPort } = get();
    if (selection.size > 0 || selectedCable || selectedPort) set({ selection: new Set(), selectedCable: null, selectedPort: null });
  },

  openBlock(id) {
    const { doc, path } = get();
    const next = [...path, id];
    if (!blockDocument(doc, next)) return;
    set({ path: next, selection: new Set(), selectedCable: null, selectedPort: null, coalesce: null });
  },

  closeBlock(depth) {
    const { path } = get();
    const to = Math.max(0, Math.min(depth ?? path.length - 1, path.length - 1));
    if (path.length === 0) return;
    set({ path: path.slice(0, to), selection: new Set([path[to]]), selectedCable: null, selectedPort: null, coalesce: null });
  },

  addModule(type, at) {
    let added: ModuleId | null = null;
    get().applyView((doc) => {
      const result = ops.addModule(doc, type, at);
      added = result.id;
      return result.doc;
    });
    if (added) set({ selection: new Set([added]), selectedCable: null });
    return added;
  },

  addModuleAtPort(type, target) {
    let added: ModuleId | null = null;
    get().applyView((doc) => {
      const result = ops.addModuleAtPort(doc, type, target);
      added = result.id;
      return result.doc;
    });
    if (added) set({ selection: new Set([added]), selectedCable: null });
    return added;
  },

  deleteSelection() {
    const { selection, selectedCable, selectedPort, path, apply, applyView } = get();
    if (selectedCable) applyView((doc) => ops.disconnect(doc, selectedCable));
    else if (selectedPort) apply((doc) => removeBlockPort(doc, path, selectedPort));
    else if (selection.size > 0) applyView((doc) => ops.removeModules(doc, selection));
    set({ selection: new Set(), selectedCable: null, selectedPort: null });
  },

  paste(clip, near) {
    let added: ModuleId[] = [];
    get().applyView((doc) => {
      const result = ops.pasteModules(doc, clip, near);
      added = result.ids;
      return result.doc;
    });
    if (added.length > 0) set({ selection: new Set(added), selectedCable: null });
    return added;
  },

  bypassSelection() {
    get().applyView((doc) => ops.toggleBypass(doc, get().selection));
  },

  blockSelection() {
    let id: ModuleId | null = null;
    get().applyView((doc) => {
      const result = makeBlock(doc, get().selection);
      id = result.id;
      return result.doc;
    });
    if (id) set({ selection: new Set([id]), selectedCable: null, selectedPort: null });
    return id;
  },

  unpackSelection() {
    const { selection } = get();
    if (selection.size !== 1) return [];
    const [block] = selection;
    let freed: ModuleId[] = [];
    get().applyView((doc) => {
      const result = unpackBlock(doc, block);
      freed = result.ids;
      return result.doc;
    });
    if (freed.length > 0) set({ selection: new Set(freed), selectedCable: null, selectedPort: null });
    return freed;
  },

  ungroupSelection() {
    let freed: ModuleId[] = [];
    get().applyView((doc) => {
      const result = ops.ungroup(doc, get().selection);
      freed = result.ids;
      return result.doc;
    });
    if (freed.length > 0) set({ selection: new Set(freed), selectedCable: null });
    return freed;
  },

  wrapSelection() {
    let id: ModuleId | null = null;
    get().applyView((doc) => {
      const result = ops.wrapInGroup(doc, get().selection);
      id = result.id;
      return result.doc;
    });
    if (id) set({ selection: new Set([id]), selectedCable: null });
    return id;
  },

  duplicateSelection() {
    let added: ModuleId[] = [];
    get().applyView((doc) => {
      const result = ops.duplicateModules(doc, get().selection);
      added = result.ids;
      return result.doc;
    });
    if (added.length > 0) set({ selection: new Set(added), selectedCable: null });
    return added;
  },

  load(doc, filePath) {
    set({
      doc,
      past: [],
      future: [],
      coalesce: null,
      path: [],
      selection: new Set(),
      selectedCable: null,
      selectedPort: null,
      filePath,
      savedDoc: doc,
    });
  },

  markSaved(filePath) {
    set({ filePath, savedDoc: get().doc });
  },
}));

/** After undo/redo, close the Blocks that are gone and drop selected things that no longer exist. */
function prune(doc: PatchDocument, state: EditorState) {
  const path = validPath(doc, state.path);
  const view = blockDocument(doc, path) ?? doc;
  const same = path === state.path;
  const ids = new Set([...view.modules.map((m) => m.id), ...(view.groups ?? []).map((g) => g.id)]);
  const selection = same ? new Set([...state.selection].filter((id) => ids.has(id))) : new Set<ModuleId>();
  const cable = state.selectedCable;
  const selectedCable = same && cable && view.cables.some((c) => ops.sameCable(c, cable)) ? cable : null;
  const ports = view.blockView ? [...view.blockView.inputs, ...view.blockView.outputs].map((p) => p.id) : [];
  const selectedPort = same && state.selectedPort && ports.includes(state.selectedPort) ? state.selectedPort : null;
  return { path, selection, selectedCable, selectedPort };
}

/** What the grid shows: the patch, or the insides of the Block open (`blockDocument`). */
export const viewOf = (state: Pick<EditorState, "doc" | "path">): PatchDocument => blockDocument(state.doc, state.path) ?? state.doc;

/** Select from what the grid shows, as `useEditor` selects from the store. */
export const useView = <T>(select: (view: PatchDocument) => T): T => useEditor((s) => select(viewOf(s)));

export const hasUnsavedChanges = (state: Pick<EditorState, "doc" | "savedDoc">) => state.doc !== state.savedDoc;
