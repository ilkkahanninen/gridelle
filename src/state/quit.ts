import * as files from "../bridge/files";
import * as app from "../bridge/quit";
import { savePatch } from "./actions";
import { hasUnsavedChanges, useEditor } from "./store";

/**
 * Keep the app told whether quitting would lose changes, and answer when it holds a quit
 * or a window close because it would. Returns the way to stop.
 */
export function startQuitGuard(): () => void {
  let unsaved = hasUnsavedChanges(useEditor.getState());
  void app.setUnsaved(unsaved);
  const unsubscribe = useEditor.subscribe((state) => {
    const now = hasUnsavedChanges(state);
    if (now === unsaved) return;
    unsaved = now;
    void app.setUnsaved(now);
  });
  const unlisten = app.onQuitRequested(() => void quitAfterAsking());
  return () => {
    unsubscribe();
    void unlisten.then((stop) => stop());
  };
}

let asking = false;

/** Quit, after asking what to do with the unsaved changes. */
export async function quitAfterAsking(): Promise<void> {
  // Asked again while the question is up (⌘Q twice): one question.
  if (asking) return;
  asking = true;
  try {
    if (await mayQuit()) await app.quit();
  } finally {
    asking = false;
  }
}

async function mayQuit(): Promise<boolean> {
  const state = useEditor.getState();
  if (!hasUnsavedChanges(state)) return true;
  const answer = await files.askSave(`“${state.doc.name}” has unsaved changes. Save them before quitting?`);
  if (answer !== "save") return answer === "discard";
  await savePatch();
  // Saving can be called off (another preset has the name) or fail, and says so itself.
  return !hasUnsavedChanges(useEditor.getState());
}
