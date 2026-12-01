import { invoke, isTauri } from "@tauri-apps/api/core";
import { ask, message, open, save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { SampleSource } from "../core/compiler";
import type { SoundFile } from "./engine";

/** A preset the user has saved: its name, which is its file's name without the ending, and where it is. */
export interface PresetFile {
  name: string;
  path: string;
}

export interface PresetList {
  /** Where presets are kept: the Gridelle folder in the user's Documents. */
  dir: string;
  presets: PresetFile[];
}

const DESKTOP_ONLY = "Saved presets need the desktop app.";

/** The saved presets, by name. */
export const listPresets = (): Promise<PresetList> =>
  isTauri() ? invoke<PresetList>("presets_list") : Promise.reject(DESKTOP_ONLY);

/**
 * Save a preset under `name` (see `presetFileName`). Resolves to the file's path. Rejects
 * with `"exists"` when there is a preset of that name already and `overwrite` is false.
 */
export const savePreset = (name: string, contents: string, overwrite: boolean): Promise<string> =>
  isTauri() ? invoke<string>("preset_save", { name, contents, overwrite }) : Promise.reject(DESKTOP_ONLY);

export const deletePreset = (path: string) => invoke<void>("preset_delete", { path });

/**
 * Write the presets that come with the editor into the presets folder: each once ever, so
 * that one the user has deleted since stays deleted. A preset under an example's name is
 * replaced only when its document version is older than `oldest`, the oldest the editor
 * opens. Nothing happens outside the desktop app.
 */
export const seedPresets = (examples: { name: string; contents: string }[], oldest: number): Promise<void> =>
  isTauri() ? invoke<void>("presets_seed", { examples, oldest }) : Promise.resolve();

/** A Block in the library (`blocks.rs`): its name, its file, and the file as it is. */
export interface LibraryFile {
  name: string;
  path: string;
  contents: string;
}

/** The Blocks in the library. Outside the desktop app there is no library: none. */
export const listLibraryBlocks = (): Promise<LibraryFile[]> =>
  isTauri() ? invoke<LibraryFile[]>("blocks_list") : Promise.resolve([]);

/**
 * Save a Block in the library under `name` (see `presetFileName`). Rejects with `"exists"`
 * when there is one of that name already and `overwrite` is false.
 */
export const saveLibraryBlock = (name: string, contents: string, overwrite: boolean): Promise<string> =>
  isTauri() ? invoke<string>("block_save", { name, contents, overwrite }) : Promise.reject(DESKTOP_ONLY);

export const deleteLibraryBlock = (path: string) => invoke<void>("block_delete", { path });

/** Show the folder the presets are in, in the file manager. It is made if it is not there yet. */
export async function showPresetFolder(): Promise<void> {
  await revealItemInDir(await invoke<string>("presets_folder"));
}

/** Ask for the folder to export into, e.g. the `Patches` folder of the Organelle's USB drive. */
export async function pickExportFolder(): Promise<string | null> {
  const path = await open({
    directory: true,
    multiple: false,
    title: "Choose where to export, for example the Patches folder on the Organelle's USB drive",
  });
  return typeof path === "string" ? path : null;
}

export const readTextFile = (path: string) => invoke<string>("read_text_file", { path });

/**
 * Write a patch folder named `folder` inside `parent`, with the sound files the patch
 * plays. Resolves to the folder's path. Rejects with `"exists"` when the folder is already
 * there and `overwrite` is false.
 */
export const exportPatch = (
  parent: string,
  folder: string,
  files: Record<string, string>,
  sounds: SoundFile[],
  overwrite: boolean,
) => invoke<string>("export_patch", { parent, folder, files, samples: sounds, overwrite });

/** The kinds of sound file a sample can be loaded from. */
export const SOUND_EXTENSIONS = ["wav", "aif", "aiff", "flac", "mp3", "ogg"];

/** Ask for a sound file. Resolves to `null` if the user cancels. */
export async function pickSoundFile(): Promise<string | null> {
  const path = await open({ multiple: false, directory: false, filters: [{ name: "Sound", extensions: SOUND_EXTENSIONS }] });
  return typeof path === "string" ? path : null;
}

/** Ask where to save a take, offering `name`. Resolves to `null` if the user cancels. */
export async function pickTakePath(name: string): Promise<string | null> {
  const path = await save({ defaultPath: name, filters: [{ name: "WAV", extensions: ["wav"] }], title: "Save the take" });
  return typeof path === "string" ? path : null;
}

/** Show a file in the file manager. */
export const revealFile = (path: string) => revealItemInDir(path);

/** What the editor shows of a sound file. */
export interface SoundInfo {
  name: string;
  /** Its length in samples, and its sample rate. */
  frames: number;
  sampleRate: number;
  /** Pairs of lowest and highest sample, left to right, to draw its picture from. */
  peaks: number[];
}

/** Read a sound file's length, rate and picture. Rejects with the reason when it cannot be read. */
export const soundInfo = (path: string): Promise<SoundInfo> =>
  isTauri() ? invoke<SoundInfo>("sample_info", { path }) : Promise.reject("Sound files need the desktop app.");

/** What the editor shows of a wavetable. */
export interface WavetableInfo {
  /** How many cycles it has as a table. */
  frames: number;
  /** The samples of a cycle in the sound it was cut from; 0 for one of the editor's own. */
  cycle: number;
  /** Some of its cycles, evenly spread, each a row of points between -1 and 1. */
  picture: number[][];
}

/** Have a wavetable made and get its picture: one of the editor's own, or a sound file cut into cycles. */
export const wavetableInfo = (source: Exclude<SampleSource, { kind: "sound" }>): Promise<WavetableInfo> =>
  isTauri() ? invoke<WavetableInfo>("wavetable_info", { source }) : Promise.reject("Wavetables are drawn in the desktop app.");

export const confirm = (text: string, okLabel: string) =>
  ask(text, { title: "Gridelle", kind: "warning", okLabel, cancelLabel: "Cancel" });

/** Ask whether to save changes that are about to be lost. Escape is Cancel. */
export async function askSave(text: string): Promise<"save" | "discard" | "cancel"> {
  const answer = await message(text, {
    title: "Gridelle",
    kind: "warning",
    buttons: { yes: "Save", no: "Don’t Save", cancel: "Cancel" },
  });
  return answer === "Save" ? "save" : answer === "Don’t Save" ? "discard" : "cancel";
}

export const showError = (text: string) => message(text, { title: "Gridelle", kind: "error" });
export const showInfo = (text: string) => message(text, { title: "Gridelle", kind: "info" });
