//! The preview engine: one Pd instance rendered into an audio output: the default one, or
//! the one the Devices pane chose, at the rate the engine started at.
//!
//! Pd's audio input, which the host stand-in passes on as `inL` and `inR` to the Audio In
//! modules, is what the Devices pane chose: an audio input device (the default one unless it
//! names another), opened only while the loaded patch has an Audio In module; or a sound
//! file playing over and over (`input_loop.rs`), whatever the patch.
//!
//! Threads:
//! - the cpal output callback renders Pd blocks and applies queued messages;
//! - the cpal input callback, while there is one, writes samples for the output callback;
//! - a forwarder thread hands Pd's output (screen text, LED, console) to the app;
//! - while a take is recorded, its writer thread drains what the callback pushes to a file
//!   (`recorder.rs`);
//! - callers (Tauri commands) only queue messages or swap patches under the Pd lock.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample, StreamConfig};

use serde::Serialize;

use super::input_loop::{LoopControl, LoopInfo, LoopReader, LoopSound};
use super::pd::{Atom, Binding, Patch, Pd, PdEvent};
use super::recorder::{self, Recording, Take, TakeInfo};
use super::scope::{self, ScopeStore};
use crate::samples::{self, SampleFile};

/// The Organelle runs Pd at this rate; the preview asks the device for the same.
pub const DEVICE_SAMPLE_RATE: u32 = 44_100;

/// Preview stand-in for the Organelle's host patch, written next to every loaded patch.
const HOST_PATCH: &str = include_str!("../../../pd-lib/host.pd");
const HOST_FILE: &str = "gridelle-host.pd";

/// Names the Organelle host listens to; the preview forwards whatever a patch sends there.
const HOST_OUTPUTS: &[&str] =
    &["screenLine1", "screenLine2", "screenLine3", "screenLine4", "screenLine5", "led"];

const FADE_MS: u64 = 12;

/// The file a patch has when it uses the audio input: only then is the input device opened.
const AUDIO_IN_FILE: &str = "ge-audio-in.pd";

/// Samples (left and right interleaved) the input side can hold for the output side.
const INPUT_CAPACITY: usize = 16_384;
/// Reading starts once this much is waiting, so that the two callbacks, which do not run
/// in step, do not leave gaps: about 23 ms at 44.1 kHz.
const INPUT_CUSHION: usize = 2_048;
/// More than this waiting means the output has fallen behind: skip ahead to the cushion.
const INPUT_MAX_LAG: usize = 8_192;

/// Output channels Pd renders: left and right for the audio device, then one for each scope.
/// The host stand-in sends what the Scope modules tap to those.
const PD_OUTPUTS: usize = 2 + scope::CHANNELS;

/// The samples of an open audio input, read by the output callback.
type InputFeed = rtrb::Consumer<f32>;

/// What the output callback is to read the audio input from: a device, or a loop.
enum Feed {
    Device(InputFeed),
    Loop(Arc<LoopSound>),
}

/// What the Devices pane chose to play into the patch: a device by its name (none: the
/// default), or a loop.
#[derive(Clone)]
enum Source {
    Device(Option<String>),
    Loop(Arc<LoopSound>),
}

/// The preview's audio input: what was chosen, what the patch needs, and what of it is open.
struct Input {
    source: Source,
    /// The loaded patch has an Audio In: a device is opened only then.
    wanted: bool,
    /// The device open, and the name it was chosen by.
    device: Option<(cpal::Stream, Option<String>)>,
    /// The loop the callback was given last: a reloaded patch hears it go on where it was.
    looping: Option<Arc<LoopSound>>,
}

/// The audio devices of one kind there are (inputs or outputs), by name, and which is the default.
#[derive(Debug, Clone, Serialize)]
pub struct DeviceList {
    pub names: Vec<String>,
    pub default: Option<String>,
}

/// What a device is called where devices are listed.
fn device_name(device: &cpal::Device) -> Option<String> {
    device.description().ok().map(|d| d.name().to_string())
}

/// The output Pd renders into: its stream, and the name it was chosen by (none: the default).
/// While one is replaced there is none for a moment: two would both run Pd.
struct Output {
    stream: Option<cpal::Stream>,
    name: Option<String>,
}

struct Message {
    recv: String,
    atoms: Vec<Atom>,
}

/// Where messages for the patch are queued, for whoever sends from a thread of its own (a MIDI
/// keyboard): they are applied at the start of the next audio callback, as `Engine::send`'s.
#[derive(Clone)]
pub struct Messenger(Arc<Mutex<rtrb::Producer<Message>>>);

impl Messenger {
    pub fn send(&self, recv: &str, atoms: Vec<Atom>) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .push(Message { recv: recv.to_string(), atoms })
            .map_err(|_| "engine message queue is full".to_string())
    }
}

/// Shared between the audio callback and the control side.
struct Shared {
    /// Reload fade, 0.0 or 1.0, stored as f32 bits.
    fade: AtomicU32,
    /// User volume 0..1, stored as f32 bits.
    volume: AtomicU32,
    /// The highest level since it was last read: input left and right, output left and
    /// right (after the volume, as heard). See `Engine::levels`.
    levels: [AtomicU32; 4],
    /// A change of audio input for the output callback to pick up: a new feed, or none.
    input_change: Mutex<Option<Option<Feed>>>,
    /// A loop's level, its restarts and where it is: set and read while it plays.
    looping: LoopControl,
    /// The take being recorded: where the callback pushes what it plays, before the volume.
    recording: Mutex<Option<rtrb::Producer<f32>>>,
    /// The take waits for a key to go down before it starts.
    armed: AtomicBool,
    /// Frames the callback could not push, the ring being full.
    lost: AtomicU64,
}

fn load(a: &AtomicU32) -> f32 {
    f32::from_bits(a.load(Ordering::Relaxed))
}

fn store(a: &AtomicU32, v: f32) {
    a.store(v.to_bits(), Ordering::Relaxed)
}

/// Raise a level to `v` if it is higher. A float of 0 or more orders as its bits do.
fn raise(a: &AtomicU32, v: f32) {
    if v.is_finite() && v > 0.0 {
        a.fetch_max(v.to_bits(), Ordering::Relaxed);
    }
}

struct Loaded {
    patches: Vec<Patch>,
    dir: PathBuf,
}

/// The take being recorded, the last one finished, and the number of the next one's file.
#[derive(Default)]
struct Recorder {
    recording: Option<Recording>,
    take: Option<Take>,
    next: u32,
}

/// How a recording is going, for the top bar.
#[derive(Debug, Clone, Serialize)]
pub struct RecordingStatus {
    /// A take is being recorded, or waits for a key: false once it stopped, by itself too.
    pub recording: bool,
    /// It waits for a key to go down.
    pub waiting: bool,
    pub seconds: f64,
}

pub struct Engine {
    shared: Arc<Shared>,
    queue: Messenger,
    loaded: Mutex<Option<Loaded>>,
    _bindings: Mutex<Vec<Binding>>,
    output: Mutex<Output>,
    /// The audio input: a device open only while the loaded patch uses it, or a loop.
    input: Mutex<Input>,
    scopes: Arc<ScopeStore>,
    recorder: Mutex<Recorder>,
    sample_rate: u32,
    revision: AtomicU64,
}

impl Engine {
    /// Open the default output device and start rendering. `on_event` is called from a
    /// background thread for everything the patch prints or sends to the host.
    pub fn start(on_event: impl Fn(PdEvent) + Send + 'static) -> Result<Engine, String> {
        if let Some(events) = Pd::init() {
            thread::Builder::new()
                .name("pd-events".into())
                .spawn(move || {
                    for event in events {
                        on_event(event);
                    }
                })
                .map_err(|e| e.to_string())?;
        }

        let device = cpal::default_host()
            .default_output_device()
            .ok_or("no audio output device found")?;
        let (config, format, channels) = output_config(&device, None)?;
        let sample_rate = config.sample_rate;

        let bindings = {
            let mut pd = Pd::lock();
            pd.init_audio_with_outputs(sample_rate, PD_OUTPUTS)?;
            pd.dsp(true);
            HOST_OUTPUTS.iter().map(|name| pd.bind(name)).collect()
        };

        let shared = Arc::new(Shared {
            fade: AtomicU32::new(1.0f32.to_bits()),
            volume: AtomicU32::new(0.8f32.to_bits()),
            levels: Default::default(),
            input_change: Mutex::new(None),
            looping: LoopControl::default(),
            recording: Mutex::new(None),
            armed: AtomicBool::new(false),
            lost: AtomicU64::new(0),
        });
        let (producer, consumer) = rtrb::RingBuffer::<Message>::new(1024);
        let scopes = Arc::new(ScopeStore::new());

        let stream = open_output(&device, config, format, channels, shared.clone(), scopes.clone(), consumer)?;

        Ok(Engine {
            shared,
            queue: Messenger(Arc::new(Mutex::new(producer))),
            loaded: Mutex::new(None),
            _bindings: Mutex::new(bindings),
            output: Mutex::new(Output { stream: Some(stream), name: None }),
            input: Mutex::new(Input { source: Source::Device(None), wanted: false, device: None, looping: None }),
            scopes,
            recorder: Mutex::default(),
            sample_rate,
            revision: AtomicU64::new(0),
        })
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    /// The highest level of the input's left and right and the output's left and right
    /// since this was last asked, each from 0 to 1 and over: what the meters show. The input
    /// is silent while the patch has no Audio In, since the input is open only then.
    pub fn levels(&self) -> [f32; 4] {
        self.shared.levels.each_ref().map(|level| f32::from_bits(level.swap(0, Ordering::Relaxed)))
    }

    /// What the Scope module on `slot` (counted from 0) shows: for each of its inputs, its
    /// last `length` samples as `columns` pairs of (lowest, highest). See `ScopeStore::picture`.
    pub fn scope(&self, slot: usize, length: usize, columns: usize, trigger: bool) -> Vec<Vec<f32>> {
        self.scopes.picture(slot, length, columns, trigger)
    }

    pub fn set_volume(&self, volume: f32) {
        store(&self.shared.volume, volume.clamp(0.0, 1.0));
    }

    /// Queue a message for a receiver in the patch (`knob1`, `notes`, a parameter name, ...).
    /// It is applied at the start of the next audio callback.
    pub fn send(&self, recv: &str, atoms: Vec<Atom>) -> Result<(), String> {
        self.queue.send(recv, atoms)
    }

    /// A sender of messages to the patch that can be kept on another thread.
    pub fn messenger(&self) -> Messenger {
        self.queue.clone()
    }

    /// Make the input what the Devices pane chose and the patch needs. A device is opened only
    /// while the patch has an Audio In; a loop plays whatever the patch, as the Organelle's
    /// input would, and goes on where it was when the patch is reloaded. Returns why the
    /// input is not what was chosen, when it is not.
    fn apply_input(&self, input: &mut Input) -> Option<String> {
        let change = |feed: Option<Feed>| *self.shared.input_change.lock().unwrap() = Some(feed);
        match input.source.clone() {
            Source::Loop(sound) => {
                input.device = None;
                if !input.looping.as_ref().is_some_and(|playing| Arc::ptr_eq(playing, &sound)) {
                    input.looping = Some(sound.clone());
                    change(Some(Feed::Loop(sound)));
                }
                None
            }
            Source::Device(name) => {
                let was_looping = input.looping.take().is_some();
                if was_looping {
                    self.shared.looping.stopped();
                }
                if !input.wanted {
                    if input.device.take().is_some() || was_looping {
                        change(None);
                    }
                    return None;
                }
                if input.device.as_ref().is_some_and(|(_, open)| *open == name) {
                    return None;
                }
                // The one open is let go of before another is asked for.
                input.device = None;
                match open_input(self.sample_rate, name.as_deref()) {
                    Ok((stream, feed, note)) => {
                        change(Some(Feed::Device(feed)));
                        input.device = Some((stream, name));
                        note
                    }
                    Err(reason) => {
                        change(None);
                        Some(reason)
                    }
                }
            }
        }
    }

    /// The audio input devices there are.
    pub fn input_devices(&self) -> DeviceList {
        let host = cpal::default_host();
        let names = host.input_devices().map(|devices| devices.filter_map(|d| device_name(&d)).collect()).unwrap_or_default();
        DeviceList { names, default: host.default_input_device().and_then(|d| device_name(&d)) }
    }

    /// The audio output devices there are.
    pub fn output_devices(&self) -> DeviceList {
        let host = cpal::default_host();
        let names = host.output_devices().map(|devices| devices.filter_map(|d| device_name(&d)).collect()).unwrap_or_default();
        DeviceList { names, default: host.default_output_device().and_then(|d| device_name(&d)) }
    }

    /// Play the preview through the output device by `name` (none: the default), at the rate
    /// the engine runs at. Returns a note when the default plays instead: no device has that
    /// name, or it failed to open. An error means nothing changed: the device cannot be used
    /// (it does not run at the engine's rate), and the one playing before goes on.
    pub fn set_output_device(&self, name: Option<String>) -> Result<Option<String>, String> {
        let host = cpal::default_host();
        let named = name.as_deref().and_then(|wanted| host.output_devices().ok()?.find(|d| device_name(d).as_deref() == Some(wanted)));
        let note = match (&name, &named) {
            (Some(wanted), None) => Some(format!("{wanted} is not connected: the default output is used.")),
            _ => None,
        };
        let device = match named {
            Some(device) => device,
            None => host.default_output_device().ok_or("No audio output device was found.")?,
        };
        let called = device_name(&device).unwrap_or_else(|| "The output".into());
        let (config, format, channels) =
            output_config(&device, Some(self.sample_rate)).map_err(|why| format!("{called} cannot be used: {why}."))?;
        let mut output = self.output.lock().unwrap();
        if output.stream.is_some() && output.name == name && note.is_none() {
            return Ok(None);
        }
        // The one playing stops before the next starts: two callbacks would both run Pd.
        output.stream = None;
        let started = self.start_output(&mut output, &device, config, format, channels);
        let result = match started {
            Ok(()) => {
                output.name = name;
                Ok(note)
            }
            Err(why) => {
                let fallback = host
                    .default_output_device()
                    .ok_or_else(|| "No audio output device was found.".to_string())
                    .and_then(|device| {
                        let (config, format, channels) = output_config(&device, Some(self.sample_rate))?;
                        self.start_output(&mut output, &device, config, format, channels)
                    });
                output.name = None;
                match fallback {
                    Ok(()) => Ok(Some(format!("{called} could not be opened ({why}): the default output plays."))),
                    Err(also) => Err(format!("{called} could not be opened ({why}), nor the default output ({also}).")),
                }
            }
        };
        drop(output);
        // The input went to the callback of the stream let go of: the new one gets it afresh.
        let mut input = self.input.lock().unwrap();
        input.device = None;
        input.looping = None;
        self.apply_input(&mut input);
        result
    }

    /// Open `device` as the output, with a message queue of its own, which `send` and every
    /// `Messenger` go to from now on.
    fn start_output(&self, output: &mut Output, device: &cpal::Device, config: StreamConfig, format: SampleFormat, channels: usize) -> Result<(), String> {
        let (producer, consumer) = rtrb::RingBuffer::<Message>::new(1024);
        let stream = open_output(device, config, format, channels, self.shared.clone(), self.scopes.clone(), consumer)?;
        *self.queue.0.lock().unwrap() = producer;
        output.stream = Some(stream);
        Ok(())
    }

    /// Play the device by `name` (none: the default) into the patch, while it has an Audio In.
    /// Returns why that cannot be, when it cannot.
    pub fn set_input_device(&self, name: Option<String>) -> Option<String> {
        let mut input = self.input.lock().unwrap();
        input.source = Source::Device(name);
        self.apply_input(&mut input)
    }

    /// Play the sound file at `path` into the patch over and over, from its start. It is read
    /// and brought to the engine's rate first; one that cannot be read changes nothing.
    pub fn set_input_loop(&self, path: &str) -> Result<LoopInfo, String> {
        let (sound, info) = LoopSound::load(path, self.sample_rate)?;
        let mut input = self.input.lock().unwrap();
        input.source = Source::Loop(Arc::new(sound));
        self.apply_input(&mut input);
        Ok(info)
    }

    pub fn set_loop_level(&self, level: f32) {
        self.shared.looping.set_level(level);
    }

    pub fn restart_loop(&self) {
        self.shared.looping.restart();
    }

    /// How far through the loop playing the input is, 0 to 1.
    pub fn loop_position(&self) -> f32 {
        self.shared.looping.position()
    }

    /// Start recording a take of what the preview plays, before the volume, in place of the
    /// last one. With `wait_for_key` it starts at the first key to go down.
    pub fn start_recording(&self, wait_for_key: bool) -> Result<(), String> {
        let mut recorder = self.recorder.lock().unwrap();
        self.end_recording(&mut recorder);
        if let Some(take) = recorder.take.take() {
            let _ = fs::remove_file(take.path);
        }
        let dir = preview_dir().join("takes");
        fs::create_dir_all(&dir).map_err(|e| format!("The take could not be written ({e})."))?;
        let path = dir.join(format!("take-{}.wav", recorder.next));
        recorder.next += 1;
        let (recording, producer) = Recording::start(path, self.sample_rate, recorder::MAX_SECONDS * self.sample_rate as u64)?;
        self.shared.lost.store(0, Ordering::Relaxed);
        self.shared.armed.store(wait_for_key, Ordering::Relaxed);
        *self.shared.recording.lock().unwrap() = Some(producer);
        recorder.recording = Some(recording);
        Ok(())
    }

    /// How the recording is going.
    pub fn recording_status(&self) -> RecordingStatus {
        let recorder = self.recorder.lock().unwrap();
        match &recorder.recording {
            Some(recording) if !recording.stopped() => RecordingStatus {
                recording: true,
                waiting: self.shared.armed.load(Ordering::Relaxed),
                seconds: recording.seconds(),
            },
            _ => RecordingStatus { recording: false, waiting: false, seconds: recorder.take.as_ref().map_or(0.0, |t| t.info.seconds) },
        }
    }

    /// Stop recording and keep the take, which is answered; or the one kept, when it had
    /// stopped by itself. A take still waiting for a key is no take: none.
    pub fn stop_recording(&self) -> Result<Option<TakeInfo>, String> {
        let mut recorder = self.recorder.lock().unwrap();
        if let Some(recording) = recorder.recording.take() {
            // The callback pushes no more once its end of the ring is taken from it.
            drop(self.shared.recording.lock().unwrap().take());
            let waited = self.shared.armed.swap(false, Ordering::Relaxed);
            let take = recording.finish(self.shared.lost.load(Ordering::Relaxed))?;
            if waited {
                let _ = fs::remove_file(take.path);
                return Ok(None);
            }
            recorder.take = Some(take);
        }
        Ok(recorder.take.as_ref().map(|take| take.info.clone()))
    }

    /// End the recording, if there is one, and throw it away.
    fn end_recording(&self, recorder: &mut Recorder) {
        if let Some(recording) = recorder.recording.take() {
            drop(self.shared.recording.lock().unwrap().take());
            self.shared.armed.store(false, Ordering::Relaxed);
            if let Ok(take) = recording.finish(0) {
                let _ = fs::remove_file(take.path);
            }
        }
    }

    /// Save a copy of the take at `path` (`.wav` added when it does not end so), keeping it.
    /// Answers where it went.
    pub fn save_take(&self, path: &str) -> Result<String, String> {
        let recorder = self.recorder.lock().unwrap();
        let take = recorder.take.as_ref().ok_or("There is no take to save.")?;
        let mut to = PathBuf::from(path);
        if !to.extension().is_some_and(|e| e.eq_ignore_ascii_case("wav")) {
            to.as_mut_os_string().push(".wav");
        }
        fs::copy(&take.path, &to).map_err(|e| format!("The take could not be saved ({e})."))?;
        Ok(to.to_string_lossy().into_owned())
    }

    /// Throw the take away.
    pub fn discard_take(&self) {
        if let Some(take) = self.recorder.lock().unwrap().take.take() {
            let _ = fs::remove_file(take.path);
        }
    }

    /// Replace the running patch with `files` (name → Pd text) and the sound files `sounds`;
    /// `entry` names the main patch. The output fades out, the patch is swapped under the Pd
    /// lock, and it fades back in. A sound file that cannot be read fails the load before
    /// anything is swapped.
    ///
    /// A patch with an Audio In module gets the computer's audio input, or the loop the Input
    /// pane chose. When a device cannot be opened the patch still loads, with silence at its
    /// input, and the reason is returned.
    pub fn load(&self, files: &HashMap<String, String>, entry: &str, sounds: &[SampleFile]) -> Result<Option<String>, String> {
        if !files.contains_key(entry) {
            return Err(format!("entry patch {entry} is not among the files"));
        }
        let sounds = samples::convert_all(sounds)?;
        let revision = self.revision.fetch_add(1, Ordering::Relaxed);
        let dir = preview_dir().join(format!("rev-{revision}"));
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        for (name, text) in files {
            if name.contains(['/', '\\']) || name.starts_with('.') || name == HOST_FILE {
                return Err(format!("invalid patch file name {name:?}"));
            }
            fs::write(dir.join(name), text).map_err(|e| e.to_string())?;
        }
        fs::write(dir.join(HOST_FILE), HOST_PATCH).map_err(|e| e.to_string())?;
        for (name, sound) in &sounds {
            fs::write(dir.join(name), &sound.wav).map_err(|e| e.to_string())?;
        }

        let mut loaded = self.loaded.lock().unwrap();
        store(&self.shared.fade, 0.0);
        thread::sleep(Duration::from_millis(FADE_MS * 2));

        let result = {
            let mut pd = Pd::lock();
            if let Some(old) = loaded.take() {
                close_patches(&mut pd, old.patches);
                let _ = fs::remove_dir_all(&old.dir);
            }
            pd.open(&dir.join(HOST_FILE)).and_then(|host| match pd.open(&dir.join(entry)) {
                Ok(main) => Ok(vec![host, main]),
                Err(e) => {
                    pd.close(host);
                    Err(e)
                }
            })
        };
        store(&self.shared.fade, 1.0);

        match result {
            Ok(patches) => {
                *loaded = Some(Loaded { patches, dir });
                let mut input = self.input.lock().unwrap();
                input.wanted = files.contains_key(AUDIO_IN_FILE);
                Ok(self.apply_input(&mut input))
            }
            Err(e) => {
                let _ = fs::remove_dir_all(&dir);
                Err(e)
            }
        }
    }
}

/// Close the patches of a load, given in the order they were opened, the last opened first.
/// The host stand-in, opened first, has the `s~ inL` and `s~ inR` that an Audio In's `r~`
/// listens to; closed before the patch, it would leave them without a sender while Pd sorts
/// its DSP again, and Pd prints "receive~ inL: no matching send".
pub fn close_patches(pd: &mut Pd, patches: Vec<Patch>) {
    for patch in patches.into_iter().rev() {
        pd.close(patch);
    }
}

/// Where this process keeps the patch revisions it loads.
fn preview_dir() -> PathBuf {
    std::env::temp_dir().join(format!("gridelle-preview-{}", std::process::id()))
}

/// Delete this process's preview files. Call once on exit.
pub fn remove_preview_files() {
    let _ = fs::remove_dir_all(preview_dir());
}

/// How an output device is opened: its own channels and sample format, at `rate`, or, with
/// none, at the Organelle's rate when the device offers it and its own otherwise (when the
/// engine starts). An error when the device does not run at `rate`.
fn output_config(device: &cpal::Device, rate: Option<u32>) -> Result<(StreamConfig, SampleFormat, usize), String> {
    let default = device.default_output_config().map_err(|e| e.to_string())?;
    let format = default.sample_format();
    let channels = default.channels() as usize;
    let offers = |wanted: u32| {
        device
            .supported_output_configs()
            .map(|mut configs| {
                configs.any(|c| {
                    c.channels() as usize == channels && c.sample_format() == format && c.min_sample_rate() <= wanted && c.max_sample_rate() >= wanted
                })
            })
            .unwrap_or(false)
    };
    let mut config: StreamConfig = default.into();
    match rate {
        None if offers(DEVICE_SAMPLE_RATE) => config.sample_rate = DEVICE_SAMPLE_RATE,
        None => {}
        Some(rate) if config.sample_rate == rate || offers(rate) => config.sample_rate = rate,
        Some(rate) => return Err(format!("it does not run at {} kHz, the rate of the preview", rate as f32 / 1000.0)),
    }
    Ok((config, format, channels))
}

/// Start rendering Pd into `device`.
fn open_output(
    device: &cpal::Device,
    config: StreamConfig,
    format: SampleFormat,
    channels: usize,
    shared: Arc<Shared>,
    scopes: Arc<ScopeStore>,
    queue: rtrb::Consumer<Message>,
) -> Result<cpal::Stream, String> {
    let stream = match format {
        SampleFormat::F32 => build::<f32>(device, config, channels, shared, scopes, queue),
        SampleFormat::I16 => build::<i16>(device, config, channels, shared, scopes, queue),
        SampleFormat::I32 => build::<i32>(device, config, channels, shared, scopes, queue),
        other => Err(format!("unsupported output sample format {other}")),
    }?;
    stream.play().map_err(|e| e.to_string())?;
    Ok(stream)
}

/// Open the audio input `name` (none: the default) at the output's sample rate. Returns the
/// stream, which records for as long as it is kept, the end to read its samples from, and a
/// note when the device by that name is not there and the default is open instead.
fn open_input(sample_rate: u32, name: Option<&str>) -> Result<(cpal::Stream, InputFeed, Option<String>), String> {
    let host = cpal::default_host();
    let named = name.and_then(|wanted| host.input_devices().ok()?.find(|d| device_name(d).as_deref() == Some(wanted)));
    let note = match (name, &named) {
        (Some(wanted), None) => Some(format!("{wanted} is not connected: the default input is used.")),
        _ => None,
    };
    let device = match named {
        Some(device) => device,
        None => host.default_input_device().ok_or("No audio input device was found.")?,
    };
    // The input has to run at the rate Pd runs at. Prefer float samples, then two channels.
    let supported = device
        .supported_input_configs()
        .map_err(|e| format!("The audio input could not be opened ({e})."))?
        .filter(|c| c.min_sample_rate() <= sample_rate && c.max_sample_rate() >= sample_rate)
        .filter(|c| matches!(c.sample_format(), SampleFormat::F32 | SampleFormat::I16 | SampleFormat::I32))
        .min_by_key(|c| (c.sample_format() != SampleFormat::F32, c.channels() != 2, c.channels()))
        .ok_or_else(|| format!("The audio input does not run at {} kHz, the rate of the output.", sample_rate as f32 / 1000.0))?;
    let format = supported.sample_format();
    let channels = supported.channels() as usize;
    let config: StreamConfig = supported.with_sample_rate(sample_rate).into();

    let (producer, feed) = rtrb::RingBuffer::<f32>::new(INPUT_CAPACITY);
    let stream = match format {
        SampleFormat::F32 => build_input::<f32>(&device, config, channels, producer),
        SampleFormat::I16 => build_input::<i16>(&device, config, channels, producer),
        _ => build_input::<i32>(&device, config, channels, producer),
    }?;
    stream.play().map_err(|e| format!("The audio input could not be started ({e})."))?;
    Ok((stream, feed, note))
}

fn build_input<T>(
    device: &cpal::Device,
    config: StreamConfig,
    channels: usize,
    mut samples: rtrb::Producer<f32>,
) -> Result<cpal::Stream, String>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let callback = move |data: &[T], _: &cpal::InputCallbackInfo| {
        for frame in data.chunks(channels.max(1)) {
            // When the output side is not keeping up, the newest samples are the ones dropped.
            if samples.slots() < 2 {
                break;
            }
            let left = f32::from_sample(frame[0]);
            // A single channel, such as a built-in microphone, goes to both sides.
            let right = frame.get(1).map_or(left, |sample| f32::from_sample(*sample));
            let _ = samples.push(left);
            let _ = samples.push(right);
        }
    };
    device
        .build_input_stream(config, callback, |err| eprintln!("audio input stream: {err}"), None)
        .map_err(|e| format!("The audio input could not be opened ({e})."))
}

/// The output callback's view of the audio input: one Pd block of it at a time.
struct InputReader {
    feed: Option<InputFeed>,
    /// Enough has gathered to read without gaps.
    primed: bool,
}

impl InputReader {
    /// Fill `block` with the next input samples, or with silence where there are none.
    fn next_block(&mut self, block: &mut [f32]) {
        block.fill(0.0);
        let Some(feed) = &mut self.feed else { return };
        let mut waiting = feed.slots();
        if waiting > INPUT_MAX_LAG {
            // Catch up, keeping left and right in step.
            let skip = (waiting - INPUT_CUSHION) & !1;
            if let Ok(chunk) = feed.read_chunk(skip) {
                chunk.commit_all();
            }
            waiting -= skip;
        }
        if !self.primed {
            self.primed = waiting >= INPUT_CUSHION;
        }
        if !self.primed {
            return;
        }
        if waiting < block.len() {
            // Ran dry: gather a cushion again instead of stuttering.
            self.primed = false;
            return;
        }
        for sample in block.iter_mut() {
            *sample = feed.pop().unwrap_or(0.0);
        }
    }
}

fn build<T>(
    device: &cpal::Device,
    config: StreamConfig,
    channels: usize,
    shared: Arc<Shared>,
    scopes: Arc<ScopeStore>,
    mut queue: rtrb::Consumer<Message>,
) -> Result<cpal::Stream, String>
where
    T: SizedSample + FromSample<f32>,
{
    // A block of Pd's output: for each frame, left, right, then the scope channels.
    let block_len = Pd::block_size() * PD_OUTPUTS;
    let mut block = vec![0.0f32; block_len];
    let mut input_block = vec![0.0f32; Pd::block_size() * 2];
    let mut input = InputReader { feed: None, primed: false };
    let mut looped: Option<LoopReader> = None;
    // Start "empty" so the first frame renders a fresh block.
    let mut pos = block_len;
    // The reload fade, which a take is recorded after, and the volume, which it is recorded before.
    let mut fade_gain = 0.0f32;
    let mut volume_gain = load(&shared.volume);
    let step = 1.0 / (config.sample_rate as f32 * FADE_MS as f32 / 1000.0);

    let callback = move |data: &mut [T], _: &cpal::OutputCallbackInfo| {
        let silence = T::from_sample(0.0f32);
        let Some(mut pd) = Pd::try_lock() else {
            // A patch swap holds the lock; it only happens after the fade-out.
            data.fill(silence);
            fade_gain = 0.0;
            // A take goes on through it, silent, so that its time stays true.
            if !shared.armed.load(Ordering::Relaxed) {
                if let Ok(mut slot) = shared.recording.try_lock() {
                    if let Some(take) = slot.as_mut() {
                        for _ in 0..data.len() / channels.max(1) {
                            recorder::push_frame(take, 0.0, 0.0);
                        }
                    }
                }
            }
            return;
        };
        let mut key_down = false;
        while let Ok(message) = queue.pop() {
            key_down |= recorder::is_note_on(&message.recv, &message.atoms);
            pd.send(&message.recv, &message.atoms);
        }
        // The audio input was opened, closed or made a loop since the last callback.
        if let Ok(mut change) = shared.input_change.try_lock() {
            if let Some(feed) = change.take() {
                input = InputReader { feed: None, primed: false };
                looped = None;
                match feed {
                    Some(Feed::Device(feed)) => input.feed = Some(feed),
                    Some(Feed::Loop(sound)) => looped = Some(LoopReader::new(sound, &shared.looping)),
                    None => {}
                }
            }
        }

        // The take being recorded, unless it is waiting for a key that has not come.
        let mut slot = shared.recording.try_lock().ok();
        let mut take = slot.as_deref_mut().and_then(Option::as_mut).filter(|take| !take.is_abandoned());
        if take.is_some() && shared.armed.load(Ordering::Relaxed) {
            if key_down {
                shared.armed.store(false, Ordering::Relaxed);
            } else {
                take = None;
            }
        }
        let mut lost = 0u64;

        let fade = load(&shared.fade);
        let volume = load(&shared.volume);
        let (mut out_left, mut out_right) = (0.0f32, 0.0f32);
        for frame in data.chunks_mut(channels) {
            if pos >= block_len {
                match &mut looped {
                    Some(reader) => reader.next_block(&mut input_block, &shared.looping),
                    None => input.next_block(&mut input_block),
                }
                // The input as Pd gets it, left and right interleaved.
                for side in 0..2 {
                    let level = input_block.iter().skip(side).step_by(2).fold(0.0f32, |m, s| m.max(s.abs()));
                    raise(&shared.levels[side], level);
                }
                pd.process_with_input(&input_block, &mut block);
                pos = 0;
            }
            fade_gain += (fade - fade_gain).clamp(-step, step);
            volume_gain += (volume - volume_gain).clamp(-step, step);
            let (left, right) = (block[pos] * fade_gain, block[pos + 1] * fade_gain);
            if let Some(take) = take.as_deref_mut() {
                if !recorder::push_frame(take, left, right) {
                    lost += 1;
                }
            }
            let (left, right) = (left * volume_gain, right * volume_gain);
            scopes.write(&block[pos + 2..pos + PD_OUTPUTS]);
            pos += PD_OUTPUTS;
            out_left = out_left.max(left.abs());
            out_right = out_right.max(right.abs());
            match frame {
                [mono] => *mono = T::from_sample((left + right) * 0.5),
                [l, r, rest @ ..] => {
                    *l = T::from_sample(left);
                    *r = T::from_sample(right);
                    rest.fill(silence);
                }
                [] => {}
            }
        }
        raise(&shared.levels[2], out_left);
        raise(&shared.levels[3], out_right);
        if lost > 0 {
            shared.lost.fetch_add(lost, Ordering::Relaxed);
        }
    };

    device
        .build_output_stream(config, callback, |err| eprintln!("audio stream: {err}"), None)
        .map_err(|e| e.to_string())
}
