# Gridelle

A desktop editor for building modular synths on a grid and exporting them as
Pure Data patches for the Critter & Guitari Organelle M.

## Develop

Prerequisites: Node 22+, Rust (stable), a C compiler.

```sh
git submodule update --init --recursive   # vendored libpd
npm install
npm run tauri dev
```

## Test

```sh
npm test          # compiler, Pd file builder, module registry
npm run test:pd   # real Pd (libpd), headless: plays the compiled fixtures, measures each module's DSP
```

`npm test` writes the compiled example patches to `tests/golden/`; each folder there
is a complete Organelle patch. `npm run test:pd` plays them in Pd and checks the result.

The engine test against a real audio device is opt-in (it plays at -40 dB):

```sh
cd src-tauri && cargo test --test engine_audio -- --ignored
```

## Presets

Patches are opened and saved in the Presets pane (the tab at the top left). **Save** (⌘S)
writes the patch as `<its name>.gridelle` in the `Gridelle` folder of your Documents, and the
pane lists what is there; a click opens one. The first time it runs, Gridelle puts a few
presets of its own in that folder. They are yours from then on: change them, or delete
them, and they stay deleted. **New patch** (⌘N) starts from the preset of that name; save a
patch of your own over it to have new patches start from that instead. To bring in a patch
saved elsewhere, copy its file into the folder ("Show folder" in the pane).

## Send over Wi-Fi

With the Organelle on the same network and its web server running, **Send to Organelle**
(⇧⌘E, or the Organelle tab at the top right) puts the patch in the device's `Patches` folder and starts it. Enter the Organelle's
IP address or host name the first time; it is remembered.

A patch folder Gridelle made earlier is replaced without asking; a same-named folder that
it did not make asks first. Module files that the patch no longer uses are removed from the
folder; any other files in it are left alone. Works with the web servers of Organelle OS 3.x–4.x (tried on a
device running 3.2) and OS 5 (written from its source, not yet tried on a device).

To try the sending code against a device from the command line (it creates and starts a
patch named `Gridelle_Test`):

```sh
cd src-tauri && ORGANELLE_ADDRESS=<address> cargo test --test organelle_send -- --ignored --nocapture
```

## MCP server

An AI assistant can build and change presets through Gridelle's MCP server, which runs
without the editor: it edits the `.gridelle` files in the same `Gridelle` folder, checks a
patch for problems and estimates its CPU on the Organelle. It makes no sound.

```sh
npm run build:mcp      # writes dist-mcp/gridelle-mcp.js, one file for Node
claude mcp add gridelle -- node "$PWD/dist-mcp/gridelle-mcp.js"   # for Claude Code; other clients start the same command
```

The editor does not notice a preset changing while it has it open: open it again from the
Presets pane. `GRIDELLE_PRESETS` and `GRIDELLE_EXPORTS` point the server at other folders
than `Documents/Gridelle` and its `Exports`.

## Layout

| Path | What |
|---|---|
| `src/core` | Document model, module registry, compiler, Pd file builder. Pure TypeScript. |
| `src/ui` | React UI. |
| `src/mcp` | The MCP server: the core's edits and compiler as tools, on preset files. Node, no editor. |
| `src/bridge` | The preview engine interface the UI talks to. |
| `src-tauri` | Rust backend: libpd wrapper, audio output, sending to the Organelle, Tauri commands. |
| `pd-lib/modules` | Pd abstractions: one per module, plus helpers they share. Pd 0.49 only: its core objects, and `bob~` and the `rev` reverbs from its `extra` folder. |
| `pd-lib/host.pd` | Preview stand-in for the Organelle's host patch. Never exported. |
| `pd-lib/spike` | Hand-written test patch for checking a device (copy it to `Patches/`). |

## Organelle target

Exports target Pd 0.49 so they run on Organelle OS 3.x, 4.x and 5.x. A few modules (Ladder,
and the Reverb's Cavern, Room and Hall algorithms) use objects from Pd's own `extra` folder, which the Organelle's Pd
includes. Patches send audio to `throw~ outL` / `throw~ outR` and never contain `dac~`. The Audio In
module reads the Organelle's input from `inL` / `inR`; in the editor it plays the computer's
audio input instead (macOS asks for microphone access the first time). A patch can have up to eight samples, each a sound file (WAV, AIFF, FLAC, MP3 or Ogg) or a blank
tape; exporting and sending copy the sound files into the patch folder as mono 16-bit WAV.
The Scope module draws
the signal patched into it in the editor, up to eight at a time; on the Organelle it does nothing.
