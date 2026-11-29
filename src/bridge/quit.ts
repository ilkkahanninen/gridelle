import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/**
 * The desktop app holds a quit or a window close while the patch has unsaved changes
 * (`src-tauri/src/quit.rs`) and asks the page, which answers with `quit` or not at all.
 * A plain browser holds nothing: a patch cannot be saved there anyway.
 */

/** Tell the app whether quitting now would lose changes. */
export const setUnsaved = (unsaved: boolean): Promise<void> =>
  isTauri() ? invoke("set_unsaved", { unsaved }) : Promise.resolve();

/** Called when the user tried to quit or close the window while it would lose changes. */
export const onQuitRequested = (handler: () => void): Promise<UnlistenFn> =>
  isTauri() ? listen("quit-requested", handler) : Promise.resolve(() => {});

/** Quit, whatever is unsaved. */
export const quit = (): Promise<void> => invoke("quit");
