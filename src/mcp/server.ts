import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { catalog, describePatch, describeTypes, healthText, wavetables } from "./describe";
import { applyOperations, operation } from "./edit";
import { listPresets, Session, ToolError, type Folders } from "./session";

/*
 * Gridelle as an MCP server, without the editor: its tools open a preset, edit it with the
 * editor's own operations, say what the compiler makes of it and save it where the editor
 * lists presets. Nothing here makes a sound; that takes the app.
 */

const INSTRUCTIONS = `Gridelle patches are modular synths on a grid, exported as Pure Data for the Critter & Guitari Organelle M. This server edits the presets of the Gridelle editor (.gridelle files) without the editor: it cannot play a patch, only build it, check it and estimate its CPU.

How to work: open_patch or new_patch, then list_modules and describe_modules for the modules you mean to use (their port and setting ids), then edit_patch with a list of operations, get_patch to see the result with its problems, and save_patch. The editor does not notice a preset changing while it has it open: tell the user to open it again from the Presets pane.

What a patch is:
- Modules joined by cables. A cable goes from an output to an input, every cable is a signal, an input takes one cable, and there are no feedback loops except through a Feedback module (its Out may be cabled back upstream; it gives out what came in a block before). A port is written "<module>.<port>".
- The voice area. A module in "voices" runs once for every voice (every note played at once); a module "outside" runs once for the whole patch. A cable leaving the voices carries all voices added up. Oscillators, envelopes and a note's own filter belong in the voices; shared effects (reverb, delay), an Arpeggiator and Audio Out belong outside. A way out of the voices and back in is a feedback loop.
- A patch is heard through an Audio Out, outside the voices.
- Inputs that follow the note (followsNote: pitch, gate or velocity) get the played note with no cable: an oscillator's Pitch, an envelope's Gate. Cable them only to do something else. The same signals are outputs of the voice area: voices.pitch, voices.gate, voices.velocity.
- Voices are never muted. An oscillator sounds for ever unless it goes through an Amp whose Level input (cv) has an envelope: that is what gives a note a beginning and an end.
- Setting inputs. Each setting with a knob has an input that multiplies it (multipliesSetting) and rests at 1 with no cable. A Modulation input (addsTo) rests at 0 and adds to another setting, scaled by its own amount setting, which starts at 0: turn it up as well. An LFO's second output (0 to 1) is the one for inputs that multiply.
- Settings are in real units (Hz, ms, semitones, dB).
- Unison groups run what is in them several times side by side, for detuned stacks; the group's Index output into an oscillator's Fine tune input spreads the copies.
- Knob pages put settings on the Organelle's four knobs: eight pages of four. Its screen shows the module's name and the setting's, so short module names read best.
- Every module runs all the time, so cost is per voice: the CPU estimate is of the Organelle, which crackles from about 85 %.`;

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

/** A tool's work, with what it could not do said as the tool's answer and not as a failure of the server. */
async function answer(work: () => Promise<string> | string) {
  try {
    return text(await work());
  } catch (error) {
    if (error instanceof ToolError) return { ...text(error.message), isError: true };
    throw error;
  }
}

export function createServer(folders: Folders): McpServer {
  const session = new Session(folders);
  const server = new McpServer({ name: "gridelle", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  const reads = { readOnlyHint: true };

  server.registerTool(
    "list_modules",
    {
      description: "The module types there are, a line each: by category, or the best matches of a search (which also knows other names: VCA, LPF, echo).",
      inputSchema: { query: z.string().optional(), category: z.string().optional().describe("One category, by name") },
      annotations: reads,
    },
    ({ query, category }) => answer(() => catalog(query, category)),
  );

  server.registerTool(
    "describe_modules",
    {
      description: "Module types in full: what each does, its inputs and outputs (ids, what they carry, what they rest at) and its settings (ids, ranges, units, options).",
      inputSchema: { types: z.array(z.string()).min(1) },
      annotations: reads,
    },
    ({ types }) => answer(() => describeTypes(types)),
  );

  server.registerTool(
    "list_wavetables",
    {
      description: "The wavetables a Wavetable oscillator can play, by group, or those matching a word.",
      inputSchema: { query: z.string().optional() },
      annotations: reads,
    },
    ({ query }) => answer(() => wavetables(query)),
  );

  server.registerTool(
    "list_presets",
    { description: "The presets in the Gridelle folder: the patches the editor lists.", annotations: reads },
    () =>
      answer(async () => {
        const presets = await listPresets(folders.presets);
        const open = session.isOpen ? `\nOpen now: ${session.doc.name}${session.unsaved ? " (unsaved changes)" : ""}.` : "";
        return `${presets.length > 0 ? presets.map((p) => p.name).join("\n") : "No presets yet."}\n\nIn ${folders.presets}.${open}`;
      }),
  );

  server.registerTool(
    "open_patch",
    {
      description: "Open a preset to work on. Answers with the patch, as get_patch does.",
      inputSchema: { name: z.string().describe("A preset's name from list_presets"), discard: z.boolean().optional().describe("Lose the unsaved changes of the patch that is open") },
    },
    ({ name, discard }) =>
      answer(async () => {
        await session.open(name, discard);
        return describePatch(session);
      }),
  );

  server.registerTool(
    "new_patch",
    {
      description: "Start a patch: a copy of the user's New patch preset (a saw through an amp with an envelope, into Audio Out, unless they changed it), in no file until save_patch. Answers with the patch.",
      inputSchema: {
        name: z.string().optional().describe("The patch's name, which is its preset's name when saved"),
        empty: z.boolean().optional().describe("Start with no modules at all"),
        discard: z.boolean().optional().describe("Lose the unsaved changes of the patch that is open"),
      },
    },
    ({ name, empty, discard }) =>
      answer(async () => {
        await session.startNew(name, empty ?? false, discard);
        return describePatch(session);
      }),
  );

  server.registerTool(
    "get_patch",
    {
      description: "The open patch: its modules (where each is, and its settings that are not at their defaults), cables, unison groups, knob pages and samples, the problems the compiler finds and the estimate of the Organelle's CPU.",
      annotations: reads,
    },
    () => answer(() => describePatch(session)),
  );

  server.registerTool(
    "edit_patch",
    {
      description:
        "Change the open patch with a list of operations, done in order, all or none: when one cannot be done nothing is changed and the answer says which and why. A module added with `as` can be named that way by the operations after it, so a whole patch can be built in one call. Answers with what each operation did (new modules' ids), then the patch's problems and CPU estimate. Nothing is written to disk until save_patch.",
      inputSchema: { operations: z.array(operation).min(1) },
    },
    ({ operations }) =>
      answer(() => {
        const { doc, notes } = applyOperations(session.doc, operations);
        session.apply(doc);
        return `${notes.join("\n")}\n\n${healthText(session)}`;
      }),
  );

  server.registerTool(
    "undo",
    { description: "Take back the last edit_patch that changed the patch. Can be repeated." },
    () =>
      answer(() => {
        session.undo();
        return `Taken back.${session.canUndo ? "" : " That was the first edit."}\n\n${healthText(session)}`;
      }),
  );

  server.registerTool(
    "save_patch",
    {
      description: "Save the open patch as a preset named after it, where the editor lists presets. Its own file is written over; another preset of the same name only with replace.",
      inputSchema: { replace: z.boolean().optional().describe("Write over another preset that has this patch's name") },
    },
    ({ replace }) =>
      answer(async () => {
        const file = await session.save(replace ?? false);
        return `Saved as ${file}. If the editor has this preset open, it shows the old one until it is opened again from the Presets pane.`;
      }),
  );

  server.registerTool(
    "export_patch",
    {
      description:
        "Write the open patch as an Organelle patch folder of Pure Data files, to copy to the device's Patches folder. Sound files (samples, wavetables) are made only by the Gridelle app: a patch that plays any is complete only when exported or sent from the app.",
    },
    () =>
      answer(async () => {
        const { folder, files, missing } = await session.export();
        const lacking =
          missing.length > 0
            ? `\nNot complete: it plays ${missing.map((m) => m.file).join(", ")}, which only the Gridelle app makes. Export or send this patch from the app instead.`
            : "";
        return `Wrote ${files.length} files to ${folder}.${lacking}`;
      }),
  );

  return server;
}
