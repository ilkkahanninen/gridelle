pub mod engine;
pub mod banks;
pub mod samples;
pub mod wavetable;
pub mod organelle;
pub mod presets;
pub mod blocks;
pub mod quit;
pub mod midi;

use std::collections::HashMap;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use engine::audio::{DeviceList, Engine, RecordingStatus};
use engine::input_loop::LoopInfo;
use engine::recorder::TakeInfo;
use engine::pd::{Atom, PdEvent};
use samples::{SampleFile, SampleInfo, Source, WavetableInfo};

/// Event name for everything the running patch prints or sends to the host.
const PD_EVENT: &str = "pd-event";

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum PdEventPayload {
    Print { text: String },
    Message { recv: String, atoms: Vec<Atom> },
}

/// The engine, or the reason it could not start (for example no audio device).
struct EngineState(Result<Engine, String>);

impl EngineState {
    fn get(&self) -> Result<&Engine, String> {
        self.0.as_ref().map_err(Clone::clone)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EngineStatus {
    running: bool,
    error: Option<String>,
    sample_rate: Option<u32>,
}

#[tauri::command]
fn engine_status(state: State<EngineState>) -> EngineStatus {
    match &state.0 {
        Ok(engine) => {
            EngineStatus { running: true, error: None, sample_rate: Some(engine.sample_rate()) }
        }
        Err(e) => EngineStatus { running: false, error: Some(e.clone()), sample_rate: None },
    }
}

/// Load a patch into the preview. The answer is `null`, or why a patch that uses the audio
/// input has to do without it.
#[tauri::command(async)]
fn engine_load(
    state: State<EngineState>,
    files: HashMap<String, String>,
    entry: String,
    samples: Vec<SampleFile>,
) -> Result<Option<String>, String> {
    state.get()?.load(&files, &entry, &samples)
}

/// What the editor shows of a sound file: its name, length, rate and a picture of it.
#[tauri::command(async)]
fn sample_info(path: String) -> Result<SampleInfo, String> {
    crate::samples::info(&path)
}

/// What the editor shows of a wavetable: how many cycles it has, and a picture of some.
#[tauri::command(async)]
fn wavetable_info(source: Source) -> Result<WavetableInfo, String> {
    crate::samples::wavetable_info(&source)
}

#[tauri::command]
fn engine_send(state: State<EngineState>, recv: String, atoms: Vec<Atom>) -> Result<(), String> {
    state.get()?.send(&recv, atoms)
}

#[tauri::command]
fn engine_set_volume(state: State<EngineState>, volume: f32) -> Result<(), String> {
    state.get()?.set_volume(volume);
    Ok(())
}

/// What the Scope module on `slot` shows: see `Engine::scope`.
#[tauri::command]
fn engine_scope(state: State<EngineState>, slot: usize, length: usize, columns: usize, trigger: bool) -> Result<Vec<Vec<f32>>, String> {
    Ok(state.get()?.scope(slot, length, columns.min(4096), trigger))
}

#[tauri::command]
fn engine_levels(state: State<EngineState>) -> Result<[f32; 4], String> {
    Ok(state.get()?.levels())
}

/// The audio input devices there are, for the Devices pane.
#[tauri::command]
fn engine_input_devices(state: State<EngineState>) -> Result<DeviceList, String> {
    Ok(state.get()?.input_devices())
}

/// The audio output devices there are, for the Devices pane.
#[tauri::command]
fn engine_output_devices(state: State<EngineState>) -> Result<DeviceList, String> {
    Ok(state.get()?.output_devices())
}

/// Play the preview through a device (none: the default). The answer is a note when that
/// device is not there; an error when it cannot be used, and the one before plays on.
#[tauri::command]
fn engine_set_output_device(state: State<EngineState>, name: Option<String>) -> Result<Option<String>, String> {
    state.get()?.set_output_device(name)
}

/// Make a device the input (none: the default). The answer is why it cannot be, if it cannot.
#[tauri::command]
fn engine_set_input_device(state: State<EngineState>, name: Option<String>) -> Result<Option<String>, String> {
    Ok(state.get()?.set_input_device(name))
}

/// Make a sound file the input, playing over and over from now. Reading it takes a moment.
#[tauri::command(async)]
fn engine_set_input_loop(state: State<'_, EngineState>, path: String) -> Result<LoopInfo, String> {
    state.get()?.set_input_loop(&path)
}

#[tauri::command]
fn engine_set_loop_level(state: State<EngineState>, level: f32) -> Result<(), String> {
    state.get()?.set_loop_level(level);
    Ok(())
}

#[tauri::command]
fn engine_restart_loop(state: State<EngineState>) -> Result<(), String> {
    state.get()?.restart_loop();
    Ok(())
}

/// The MIDI inputs there are, for the Devices pane.
#[tauri::command]
fn midi_inputs() -> Result<Vec<String>, String> {
    midi::Midi::inputs()
}

/// Play the patch from the MIDI keyboard by `name`, or from none. Each note it plays is also
/// told to the editor as a `midi-note` event.
#[tauri::command]
fn midi_connect(app: AppHandle, state: State<EngineState>, midi: State<midi::Midi>, name: Option<String>) -> Result<(), String> {
    let to = state.get()?.messenger();
    midi.connect(name.as_deref(), &to, &app)
}

/// How far through the loop the input is, 0 to 1, for the Devices pane's playhead.
#[tauri::command]
fn engine_loop_position(state: State<EngineState>) -> Result<f32, String> {
    Ok(state.get()?.loop_position())
}

/// Start recording a take of what the preview plays; with `waitForKey`, at the first key down.
#[tauri::command]
fn engine_start_recording(state: State<EngineState>, wait_for_key: bool) -> Result<(), String> {
    state.get()?.start_recording(wait_for_key)
}

#[tauri::command]
fn engine_recording_status(state: State<EngineState>) -> Result<RecordingStatus, String> {
    Ok(state.get()?.recording_status())
}

/// Stop recording and answer the take; `null` when it was still waiting for a key.
#[tauri::command(async)]
fn engine_stop_recording(state: State<'_, EngineState>) -> Result<Option<TakeInfo>, String> {
    state.get()?.stop_recording()
}

/// Save a copy of the take at the path the save dialog gave, and answer where it went.
#[tauri::command(async)]
fn engine_save_take(state: State<'_, EngineState>, path: String) -> Result<String, String> {
    state.get()?.save_take(&path)
}

#[tauri::command]
fn engine_discard_take(state: State<EngineState>) -> Result<(), String> {
    state.get()?.discard_take();
    Ok(())
}

#[tauri::command(async)]
fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Where the user's presets are kept: a Gridelle folder in their Documents.
fn presets_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let documents = app.path().document_dir().map_err(|e| format!("The Documents folder could not be found ({e})."))?;
    Ok(documents.join("Gridelle"))
}

/// The saved presets, and the directory they are in.
#[tauri::command(async)]
fn presets_list(app: AppHandle) -> Result<presets::Presets, String> {
    presets::list(&presets_dir(&app)?)
}

/// Save a preset under `name` and answer its path. Fails with "exists" when there is one
/// of that name already, unless `overwrite` is set.
#[tauri::command(async)]
fn preset_save(app: AppHandle, name: String, contents: String, overwrite: bool) -> Result<String, String> {
    presets::save(&presets_dir(&app)?, &name, &contents, overwrite)
}

/// Write the presets that come with the editor into the presets directory: each once ever.
#[tauri::command(async)]
fn presets_seed(app: AppHandle, examples: Vec<presets::Example>, oldest: f64) -> Result<(), String> {
    presets::seed(&presets_dir(&app)?, &examples, oldest)
}

/// The presets directory, made if it is not there: for showing it in the file manager.
#[tauri::command(async)]
fn presets_folder(app: AppHandle) -> Result<String, String> {
    let dir = presets_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("The folder {} could not be made ({e}).", dir.display()))?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn preset_delete(app: AppHandle, path: String) -> Result<(), String> {
    presets::delete(&presets_dir(&app)?, &path)
}

/// The Block library: a folder of its own beside the presets.
fn blocks_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(presets_dir(app)?.join("Blocks"))
}

/// The Blocks in the library, each with its file's contents.
#[tauri::command(async)]
fn blocks_list(app: AppHandle) -> Result<Vec<blocks::LibraryBlock>, String> {
    blocks::list(&blocks_dir(&app)?)
}

/// Save a Block in the library under `name` and answer its path. Fails with "exists" when
/// there is one of that name already, unless `overwrite` is set.
#[tauri::command(async)]
fn block_save(app: AppHandle, name: String, contents: String, overwrite: bool) -> Result<String, String> {
    blocks::save(&blocks_dir(&app)?, &name, &contents, overwrite)
}

#[tauri::command(async)]
fn block_delete(app: AppHandle, path: String) -> Result<(), String> {
    blocks::delete(&blocks_dir(&app)?, &path)
}

/// A single path component made only of characters that are safe in a patch folder.
fn is_plain_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '~'))
}

/// Write an Organelle patch folder `folder` inside `parent`, with the patch's sound files
/// `samples`, and return its path. Fails with "exists" if the folder is already there,
/// unless `overwrite` is set; overwriting replaces same-named files and leaves anything
/// else in the folder alone.
#[tauri::command(async)]
fn export_patch(
    parent: String,
    folder: String,
    files: HashMap<String, String>,
    samples: Vec<SampleFile>,
    overwrite: bool,
) -> Result<String, String> {
    if !is_plain_name(&folder) || files.keys().any(|name| !is_plain_name(name)) {
        return Err("invalid patch or file name".into());
    }
    let dir = std::path::Path::new(&parent).join(&folder);
    if dir.exists() && !overwrite {
        return Err("exists".into());
    }
    // Read the sound files first: a patch folder without its sounds is no use.
    let sounds = crate::samples::convert_all(&samples)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    for (name, sound) in &sounds {
        std::fs::write(dir.join(name), &sound.wav).map_err(|e| e.to_string())?;
    }
    for (name, text) in &files {
        std::fs::write(dir.join(name), text).map_err(|e| e.to_string())?;
    }
    Ok(dir.to_string_lossy().into_owned())
}

/// Send a patch folder to an Organelle on the network and start it there.
/// Fails with "exists" under the same rule as [`organelle::send_patch`].
#[tauri::command(async)]
fn organelle_send(
    address: String,
    folder: String,
    files: HashMap<String, String>,
    samples: Vec<SampleFile>,
    replace: bool,
) -> Result<organelle::SendReport, String> {
    if !is_plain_name(&folder) || files.keys().any(|name| !is_plain_name(name)) {
        return Err("invalid patch or file name".into());
    }
    organelle::send_patch(&address, &folder, &files, &samples, replace)
}

fn start_engine(app: &AppHandle) -> EngineState {
    let handle = app.clone();
    EngineState(Engine::start(move |event| {
        let payload = match event {
            PdEvent::Print(text) => PdEventPayload::Print { text },
            PdEvent::Message { recv, atoms } => PdEventPayload::Message { recv, atoms },
        };
        let _ = handle.emit(PD_EVENT, payload);
    }))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            quit::install(app.handle());
            let state = start_engine(app.handle());
            if let Err(e) = &state.0 {
                eprintln!("preview engine did not start: {e}");
            }
            app.manage(state);
            app.manage(midi::Midi::default());
            Ok(())
        })
        .on_window_event(quit::on_window_event)
        .invoke_handler(tauri::generate_handler![
            engine_status,
            engine_load,
            engine_send,
            engine_set_volume,
            engine_levels,
            engine_input_devices,
            engine_output_devices,
            engine_set_output_device,
            engine_set_input_device,
            engine_set_input_loop,
            engine_set_loop_level,
            engine_restart_loop,
            engine_loop_position,
            engine_start_recording,
            engine_recording_status,
            engine_stop_recording,
            engine_save_take,
            engine_discard_take,
            midi_inputs,
            midi_connect,
            engine_scope,
            sample_info,
            wavetable_info,
            presets_list,
            preset_save,
            preset_delete,
            presets_folder,
            blocks_list,
            block_save,
            block_delete,
            presets_seed,
            read_text_file,
            export_patch,
            organelle_send,
            quit::set_unsaved,
            quit::quit
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                engine::audio::remove_preview_files();
            }
        });
}
