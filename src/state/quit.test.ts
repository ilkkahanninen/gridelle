import { beforeEach, describe, expect, it, vi } from "vitest";
import { basicSynth } from "../core/fixtures";

vi.mock("../bridge/organelle", () => ({ sendPatch: vi.fn() }));
vi.mock("../bridge/files", () => ({
  askSave: vi.fn(),
  confirm: vi.fn(),
  showError: vi.fn(),
  showInfo: vi.fn(),
  listPresets: vi.fn(),
  savePreset: vi.fn(),
  deletePreset: vi.fn(),
  readTextFile: vi.fn(),
}));
vi.mock("../bridge/quit", () => ({ setUnsaved: vi.fn(), onQuitRequested: vi.fn(), quit: vi.fn() }));

import * as files from "../bridge/files";
import * as app from "../bridge/quit";
import { quitAfterAsking, startQuitGuard } from "./quit";
import { hasUnsavedChanges, useEditor } from "./store";

const DIR = "/Users/someone/Documents/Gridelle";
const at = (name: string) => `${DIR}/${name}.gridelle`;
const askSave = vi.mocked(files.askSave);
const save = vi.mocked(files.savePreset);
const quit = vi.mocked(app.quit);
const editor = () => useEditor.getState();
const edit = (voices: number) => editor().apply((doc) => ({ ...doc, voices }));

beforeEach(() => {
  vi.clearAllMocks();
  editor().load(basicSynth, at("Basic Synth"));
  save.mockImplementation(async (name) => at(name));
  vi.mocked(files.listPresets).mockResolvedValue({ dir: DIR, presets: [] });
  vi.mocked(app.onQuitRequested).mockResolvedValue(() => {});
});

describe("quitAfterAsking", () => {
  it("quits without asking when nothing is unsaved", async () => {
    await quitAfterAsking();
    expect(askSave).not.toHaveBeenCalled();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it("quits without saving on Don't Save", async () => {
    edit(2);
    askSave.mockResolvedValue("discard");
    await quitAfterAsking();
    expect(askSave).toHaveBeenCalledWith("“Basic Synth” has unsaved changes. Save them before quitting?");
    expect(save).not.toHaveBeenCalled();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it("stays on Cancel", async () => {
    edit(2);
    askSave.mockResolvedValue("cancel");
    await quitAfterAsking();
    expect(save).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
    expect(hasUnsavedChanges(editor())).toBe(true);
  });

  it("saves, then quits, on Save", async () => {
    edit(2);
    askSave.mockResolvedValue("save");
    await quitAfterAsking();
    expect(save.mock.calls.map(([name, , overwrite]) => [name, overwrite])).toEqual([["Basic Synth", true]]);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it("stays when saving fails", async () => {
    edit(2);
    askSave.mockResolvedValue("save");
    save.mockRejectedValueOnce("The folder could not be made.");
    await quitAfterAsking();
    expect(files.showError).toHaveBeenCalledWith("Could not save the preset. The folder could not be made.");
    expect(quit).not.toHaveBeenCalled();
  });

  it("stays when saving is called off at replacing another preset", async () => {
    editor().load(basicSynth, null);
    edit(2);
    askSave.mockResolvedValue("save");
    save.mockRejectedValueOnce("exists");
    vi.mocked(files.confirm).mockResolvedValue(false);
    await quitAfterAsking();
    expect(quit).not.toHaveBeenCalled();
  });

  it("asks once when asked again while the question is up", async () => {
    edit(2);
    let answer!: (a: "discard") => void;
    askSave.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const first = quitAfterAsking();
    await quitAfterAsking();
    answer("discard");
    await first;
    expect(askSave).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(1);
  });
});

describe("startQuitGuard", () => {
  const told = () => vi.mocked(app.setUnsaved).mock.calls.map(([unsaved]) => unsaved);

  it("tells the app when the patch comes to have unsaved changes and when it no longer has", async () => {
    const stop = startQuitGuard();
    edit(2);
    edit(3);
    editor().undo();
    editor().undo();
    edit(5);
    editor().markSaved(at("Basic Synth"));
    stop();
    edit(6);
    expect(told()).toEqual([false, true, false, true, false]);
  });

  it("asks when the app holds a quit", async () => {
    let request!: () => void;
    vi.mocked(app.onQuitRequested).mockImplementation(async (handler) => {
      request = handler;
      return () => {};
    });
    const stop = startQuitGuard();
    edit(2);
    askSave.mockResolvedValue("cancel");
    request();
    await vi.waitFor(() => expect(askSave).toHaveBeenCalledTimes(1));
    expect(quit).not.toHaveBeenCalled();
    stop();
  });
});
