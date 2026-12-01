import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { compile, type CompileResult } from "../core/compiler";
import { newPatch } from "../core/fixtures";
import { removeModules, settle } from "../core/model/ops";
import { exportFolderName, FILE_EXTENSION, parseDocument, serializeDocument } from "../core/model/serialize";
import type { PatchDocument } from "../core/model/types";
import { abstractionLibrary } from "../core/pdlib";
import { NEW_PATCH_NAME, presetFileName } from "../core/presets";
import { VOICE_ABSTRACTION } from "../core/modules/registry";

/*
 * The patch the server works on, and the files it reads and writes. There is no editor
 * here: a patch is opened from the presets folder the editor lists, edited in memory, and
 * saved back there, by the rules the editor saves by (`src-tauri/src/presets.rs`).
 */

/** What a tool answers when it cannot do what was asked: a sentence for whoever called it. */
export class ToolError extends Error {}

export interface Folders {
  /** The `.gridelle` files the editor lists: `Documents/Gridelle`. */
  presets: string;
  /** Where exported patch folders go. */
  exports: string;
}

/** The editor's presets folder, and a folder in it for exports; either can be set from outside. */
export function defaultFolders(env: Record<string, string | undefined> = process.env): Folders {
  const presets = env.GRIDELLE_PRESETS || path.join(os.homedir(), "Documents", "Gridelle");
  return { presets, exports: env.GRIDELLE_EXPORTS || path.join(presets, "Exports") };
}

export interface Preset {
  name: string;
  path: string;
}

const ENDING = `.${FILE_EXTENSION}`;

/** The presets in the folder, as the editor lists them: by name, hidden files left out. */
export async function listPresets(dir: string): Promise<Preset[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ToolError(`The presets in ${dir} could not be listed (${(error as Error).message}).`);
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(ENDING) && !entry.name.startsWith(".") && entry.name.length > ENDING.length)
    .map((entry) => ({ name: entry.name.slice(0, -ENDING.length), path: path.join(dir, entry.name) }))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.name.localeCompare(b.name));
}

const exists = (file: string) => fs.access(file).then(() => true, () => false);

/** How many edits can be taken back. */
const MAX_HISTORY = 100;

export class Session {
  private current: PatchDocument | null = null;
  /** The patch as it is in its file, or as it was when it was started. */
  private saved: PatchDocument | null = null;
  /** The preset file the patch was opened from or last saved to. */
  file: string | null = null;
  private history: PatchDocument[] = [];

  constructor(readonly folders: Folders) {}

  get isOpen(): boolean {
    return this.current !== null;
  }

  get doc(): PatchDocument {
    if (!this.current) throw new ToolError("No patch is open. Open one with open_patch, or start one with new_patch.");
    return this.current;
  }

  get unsaved(): boolean {
    return this.current !== this.saved;
  }

  get canUndo(): boolean {
    return this.history.length > 0;
  }

  /** Edits never mutate, and give the same document back when nothing changed. */
  apply(next: PatchDocument): void {
    if (next === this.doc) return;
    this.history.push(this.doc);
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.current = next;
  }

  undo(): void {
    const before = this.history.pop();
    if (!before) throw new ToolError("There is nothing to undo.");
    this.current = before;
  }

  private start(doc: PatchDocument, file: string | null): void {
    this.current = this.saved = doc;
    this.file = file;
    this.history = [];
  }

  private mayLeave(discard: boolean): void {
    if (this.current && this.unsaved && !discard) {
      throw new ToolError(`${this.current.name} has unsaved changes. Save it with save_patch first, or pass discard: true to lose them.`);
    }
  }

  async open(name: string, discard = false): Promise<void> {
    this.mayLeave(discard);
    const presets = await listPresets(this.folders.presets);
    const preset = presets.find((p) => p.name === name) ?? presets.find((p) => p.name.toLowerCase() === name.trim().toLowerCase());
    if (!preset) throw new ToolError(`There is no preset called ${JSON.stringify(name)} in ${this.folders.presets}. See list_presets.`);
    // As the editor opens one: tiles that have changed shape since are moved apart.
    this.start(settle(await readPatch(preset.path)), preset.path);
  }

  /**
   * A new patch: a copy of the user's "New patch" preset, as in the editor, or of the
   * editor's own when that file is gone. It is in no file until it is saved.
   */
  async startNew(name: string | undefined, empty: boolean, discard = false): Promise<void> {
    this.mayLeave(discard);
    const base = path.join(this.folders.presets, NEW_PATCH_NAME + ENDING);
    let doc = newPatch;
    if (await exists(base)) {
      try {
        doc = settle(await readPatch(base));
      } catch {
        // A base that cannot be read is no base.
      }
    }
    if (empty) doc = removeModules(doc, new Set([...doc.modules.map((m) => m.id), ...(doc.groups ?? []).map((g) => g.id)]));
    this.start({ ...doc, name: name?.trim() || doc.name }, null);
  }

  /**
   * Save the patch as `<its name>.gridelle`. Its own file is written over; another preset
   * of that name only with `replace`, which is the question the editor asks.
   */
  async save(replace: boolean): Promise<string> {
    const doc = this.doc;
    const name = presetFileName(doc.name);
    const target = path.join(this.folders.presets, name + ENDING);
    if (target !== this.file && !replace && (await exists(target))) {
      throw new ToolError(`There is already a preset called ${name}. Pass replace: true to write over it, or rename the patch to save it beside it.`);
    }
    await fs.mkdir(this.folders.presets, { recursive: true });
    // Written beside it under a hidden name and moved into place, so that a save that fails
    // half way leaves the preset as it was.
    const partial = path.join(this.folders.presets, `.${name}${ENDING}.saving`);
    try {
      await fs.writeFile(partial, serializeDocument(doc));
      await fs.rename(partial, target);
    } catch (error) {
      await fs.rm(partial, { force: true });
      throw new ToolError(`${name} could not be saved (${(error as Error).message}).`);
    }
    this.saved = doc;
    this.file = target;
    return target;
  }

  compiled(): CompileResult {
    return compile(this.doc, abstractionLibrary);
  }

  /**
   * Write the patch as an Organelle patch folder. A folder of that name is written into only
   * when it is one of Gridelle's (it has `ge-voice.pd`), as on the device; the `ge-*.pd`
   * files the patch no longer has are taken out of it, and nothing else in it is touched.
   */
  async export(): Promise<{ folder: string; files: string[]; missing: CompileResult["samples"] }> {
    const result = this.compiled();
    if (!result.ok) {
      const errors = result.diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
      throw new ToolError(`The patch has errors, so there is nothing to export: ${errors.join(" ")}`);
    }
    const folder = path.join(this.folders.exports, exportFolderName(this.doc.name));
    let there: string[] = [];
    try {
      there = await fs.readdir(folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new ToolError(`${folder} could not be read (${(error as Error).message}).`);
    }
    if (there.length > 0 && !there.includes(`${VOICE_ABSTRACTION}.pd`)) {
      throw new ToolError(`${folder} holds something that is not a Gridelle patch, so it is left alone. Rename the patch to export it elsewhere.`);
    }
    await fs.mkdir(folder, { recursive: true });
    for (const stale of there) {
      if (/^ge-.*\.pd$/.test(stale) && !(stale in result.files)) await fs.rm(path.join(folder, stale), { force: true });
    }
    const files = Object.keys(result.files).sort();
    for (const file of files) await fs.writeFile(path.join(folder, file), result.files[file]);
    return { folder, files, missing: result.samples };
  }
}

async function readPatch(file: string): Promise<PatchDocument> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    throw new ToolError(`${file} could not be read (${(error as Error).message}).`);
  }
  try {
    return parseDocument(text);
  } catch (error) {
    throw new ToolError(`${path.basename(file)}: ${(error as Error).message}`);
  }
}
