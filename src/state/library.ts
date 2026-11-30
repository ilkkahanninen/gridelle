/**
 * The Block library: Blocks saved to be put in any patch (`blocks.rs`, in
 * `Documents/Gridelle/Blocks`). The module browser shows them as a group of its own, from
 * which a copy is put on the grid as any module is (`useUi.placing` as `library:<path>`).
 */

import { create } from "zustand";
import { parseBlock, serializeBlock } from "../core/model/serialize";
import type { ModuleInstance } from "../core/model/types";
import { presetFileName } from "../core/presets";
import * as files from "../bridge/files";

export interface LibraryEntry {
  /** Its file's name, which is the Block's. */
  name: string;
  path: string;
  module: ModuleInstance;
}

interface LibraryState {
  blocks: LibraryEntry[];
}

export const useLibrary = create<LibraryState>(() => ({ blocks: [] }));

/** What the module browser puts in `useUi.placing` for a Block of the library. */
export const LIBRARY_PREFIX = "library:";

/** The Block of the library that `placing` names, if it names one. */
export function libraryEntry(placing: string | null): LibraryEntry | undefined {
  if (!placing?.startsWith(LIBRARY_PREFIX)) return undefined;
  const path = placing.slice(LIBRARY_PREFIX.length);
  return useLibrary.getState().blocks.find((b) => b.path === path);
}

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Read the library again. A file that is not a Block is left out. */
export async function refreshLibrary(): Promise<void> {
  try {
    const found = await files.listLibraryBlocks();
    const blocks = found.flatMap((file) => {
      try {
        return [{ name: file.name, path: file.path, module: parseBlock(file.contents) }];
      } catch {
        return [];
      }
    });
    useLibrary.setState({ blocks });
  } catch {
    // An unreadable library is an empty one: nothing to offer.
    useLibrary.setState({ blocks: [] });
  }
}

/** Save a Block in the library under its name, asking before one of that name is replaced. */
export async function saveToLibrary(module: ModuleInstance): Promise<void> {
  const name = presetFileName(module.name ?? "Block");
  const contents = serializeBlock({ ...module, x: 0, y: 0 });
  try {
    await files.saveLibraryBlock(name, contents, false);
  } catch (e) {
    if (e !== "exists") {
      await files.showError(text(e));
      return;
    }
    if (!(await files.confirm(`The library has a Block called “${name}” already. Replace it?`, "Replace"))) return;
    try {
      await files.saveLibraryBlock(name, contents, true);
    } catch (again) {
      await files.showError(text(again));
      return;
    }
  }
  await refreshLibrary();
}

/** Take a Block out of the library, once asked. Patches that have a copy of it keep theirs. */
export async function deleteFromLibrary(entry: LibraryEntry): Promise<void> {
  if (!(await files.confirm(`Delete “${entry.name}” from the library? Patches that have it keep their copies.`, "Delete"))) return;
  try {
    await files.deleteLibraryBlock(entry.path);
  } catch (e) {
    await files.showError(text(e));
  }
  await refreshLibrary();
}
