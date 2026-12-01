//! Sound files for the sample modules, and wavetables for the Wavetable oscillator.
//!
//! A patch refers to a sound file where it is on this computer. Whoever writes a patch
//! folder (the preview, an export, a send to the Organelle) gets it here as the one kind of
//! file the Organelle's Pd 0.49 is sure to read: a mono, 16-bit WAV at the file's own rate.
//! WAV, AIFF, FLAC, MP3 and Ogg Vorbis are decoded; several channels are mixed to one.
//!
//! A wavetable is written the same way, as the table `wavetable.rs` builds: from one of
//! the editor's own banks, or from a sound file cut into cycles.

use std::collections::HashMap;
use std::fs::File;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as DecodeError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

use crate::banks;
use crate::wavetable::{self, Cycle};

/// The longest sound that is taken, in seconds. A table of this at 48 kHz is 58 MB in Pd.
pub const MAX_SECONDS: u64 = 300;

/// Pairs of lowest and highest sample that a sound's picture is drawn from.
const PICTURE_COLUMNS: usize = 256;

/// A file of sound in a patch folder: the name it has there, and what it is made from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SampleFile {
    pub file: String,
    pub source: Source,
}

/// What a patch's file of sound is made from. `SampleSource` in `src/core/compiler/index.ts`
/// is the same from the other side.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Source {
    /// A sound file where it is now, as it sounds.
    Sound { path: String },
    /// A sound file read as a wavetable: cut into cycles of `cycle` samples, or of a length
    /// worked out from the file when that is not given.
    Wavetable {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cycle: Option<usize>,
    },
    /// A wavetable of the editor's own, by its id in `banks/banks.json`.
    Bank { id: String },
}

impl SampleFile {
    /// A sound file under the name `file`.
    pub fn sound(file: &str, path: &str) -> Self {
        SampleFile { file: file.to_string(), source: Source::Sound { path: path.to_string() } }
    }

    /// The same with a path that is not from the root taken as one from `folder`: the
    /// fixtures name their sounds from the top of the repo.
    pub fn within(mut self, folder: &Path) -> Self {
        if let Source::Sound { path } | Source::Wavetable { path, .. } = &mut self.source {
            if Path::new(path).is_relative() {
                *path = folder.join(&*path).to_string_lossy().into_owned();
            }
        }
        self
    }
}

/// What the editor shows of a wavetable.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WavetableInfo {
    /// How many cycles it has as a table: at most `wavetable::MAX_FRAMES`.
    pub frames: usize,
    /// The samples of a cycle in the sound it was cut from; 0 for one of the editor's own.
    pub cycle: usize,
    /// Some of its cycles, evenly spread, each a row of points between -1 and 1.
    pub picture: Vec<Vec<f32>>,
}

/// What the editor shows of a sound file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleInfo {
    /// The file's name, without its folders.
    pub name: String,
    pub frames: usize,
    pub sample_rate: u32,
    /// `PICTURE_COLUMNS` pairs of (lowest, highest), left to right; fewer for a very short sound.
    pub peaks: Vec<f32>,
}

/// A decoded sound: one channel, at its own rate.
#[derive(Debug, Clone, PartialEq)]
pub struct Sound {
    pub rate: u32,
    pub samples: Vec<f32>,
}

/// A sound file as the patch folder gets it.
pub struct Converted {
    pub rate: u32,
    /// The length of a sound in samples; the number of cycles of a wavetable.
    pub frames: usize,
    /// The bytes of a mono, 16-bit WAV.
    pub wav: Vec<u8>,
    pub peaks: Vec<f32>,
    /// For a wavetable: the length of the cycles it was cut into, and its picture.
    pub cycle: usize,
    pub picture: Vec<Vec<f32>>,
}

/// Cycles of a wavetable's picture, and the points of each.
const PICTURE_FRAMES: usize = 12;
const PICTURE_POINTS: usize = 64;

fn file_name(path: &str) -> String {
    Path::new(path).file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string())
}

/// Decode a sound file and mix its channels to one.
pub fn decode(path: &str) -> Result<Sound, String> {
    let (rate, samples) = read(path, 1, |data, channels, out| {
        out.extend(data.chunks(channels).map(|frame| frame.iter().sum::<f32>() / channels as f32));
    })?;
    Ok(Sound { rate, samples })
}

/// A decoded sound in two channels, left and right interleaved, at its own rate.
#[derive(Debug, Clone, PartialEq)]
pub struct StereoSound {
    pub rate: u32,
    pub samples: Vec<f32>,
}

/// Decode a sound file into two channels: a mono file on both sides, of more than two
/// channels the first two. What the preview's input plays as a loop (`engine/input_loop.rs`).
pub fn decode_stereo(path: &str) -> Result<StereoSound, String> {
    let (rate, samples) = read(path, 2, |data, channels, out| {
        for frame in data.chunks(channels) {
            out.push(frame[0]);
            out.push(*frame.get(1).unwrap_or(&frame[0]));
        }
    })?;
    Ok(StereoSound { rate, samples })
}

/// Decode a sound file: `keep` is given each packet's samples, interleaved, and its number
/// of channels, and adds `width` values a frame to the sound. The rate and what it kept.
fn read(path: &str, width: usize, mut keep: impl FnMut(&[f32], usize, &mut Vec<f32>)) -> Result<(u32, Vec<f32>), String> {
    let name = file_name(path);
    let unreadable = |why: String| format!("{name} could not be read as a sound file ({why}).");

    let file = File::open(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => format!("{name} is not where the patch expects it: {path}"),
        _ => format!("{name} could not be opened ({e})."),
    })?;
    let mut hint = Hint::new();
    if let Some(extension) = Path::new(path).extension().and_then(|e| e.to_str()) {
        hint.with_extension(extension);
    }
    let stream = MediaSourceStream::new(Box::new(file), Default::default());
    let probed = symphonia::default::get_probe()
        .format(&hint, stream, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|_| unreadable("it is not WAV, AIFF, FLAC, MP3 or Ogg Vorbis".into()))?;
    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|track| track.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| unreadable("there is no sound in it".into()))?;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| unreadable(e.to_string()))?;

    let mut rate = track.codec_params.sample_rate.unwrap_or(0);
    let mut samples: Vec<f32> = Vec::new();
    let mut buffer: Option<SampleBuffer<f32>> = None;
    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            // The end of the file arrives as an error.
            Err(DecodeError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(DecodeError::ResetRequired) => break,
            Err(e) => return Err(unreadable(e.to_string())),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            // A damaged packet is skipped, as players do.
            Err(DecodeError::DecodeError(_)) => continue,
            Err(e) => return Err(unreadable(e.to_string())),
        };
        let spec = *decoded.spec();
        let channels = spec.channels.count().max(1);
        rate = spec.rate;
        let buffer = buffer.get_or_insert_with(|| SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        if buffer.capacity() < decoded.capacity() * channels {
            *buffer = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        }
        buffer.copy_interleaved_ref(decoded);
        keep(buffer.samples(), channels, &mut samples);
        if rate > 0 && samples.len() as u64 > MAX_SECONDS * rate as u64 * width as u64 {
            return Err(format!("{name} is longer than {} minutes, which is more than a sample can be.", MAX_SECONDS / 60));
        }
    }
    if rate == 0 || samples.is_empty() {
        return Err(unreadable("there is no sound in it".into()));
    }
    Ok((rate, samples))
}

/// A mono, 16-bit WAV of the sound.
pub fn wav_bytes(sound: &Sound) -> Vec<u8> {
    let data = (sound.samples.len() * 2) as u32;
    let mut bytes = Vec::with_capacity(44 + data as usize);
    bytes.extend(b"RIFF");
    bytes.extend((36 + data).to_le_bytes());
    bytes.extend(b"WAVEfmt ");
    bytes.extend(16u32.to_le_bytes());
    bytes.extend(1u16.to_le_bytes()); // PCM
    bytes.extend(1u16.to_le_bytes()); // one channel
    bytes.extend(sound.rate.to_le_bytes());
    bytes.extend((sound.rate * 2).to_le_bytes());
    bytes.extend(2u16.to_le_bytes());
    bytes.extend(16u16.to_le_bytes());
    bytes.extend(b"data");
    bytes.extend(data.to_le_bytes());
    for sample in &sound.samples {
        bytes.extend(((sample.clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes());
    }
    bytes
}

/// The lowest and highest sample of each of up to `columns` stretches of the sound.
pub(crate) fn peaks(samples: &[f32], columns: usize) -> Vec<f32> {
    let columns = columns.min(samples.len());
    let mut picture = Vec::with_capacity(columns * 2);
    for column in 0..columns {
        let part = &samples[column * samples.len() / columns..(column + 1) * samples.len() / columns];
        let (low, high) = part.iter().fold((f32::MAX, f32::MIN), |(lo, hi), s| (lo.min(*s), hi.max(*s)));
        picture.extend([low, high]);
    }
    picture
}

/// What a file was when it was converted: a changed file is converted again.
#[derive(Clone, Copy, PartialEq)]
struct Stamp {
    modified: Option<SystemTime>,
    length: u64,
}

/// What one of the editor's own wavetables is "stamped" with: it never changes.
const BUILT_IN: Stamp = Stamp { modified: None, length: 0 };

fn stamp(path: &str) -> Option<Stamp> {
    let meta = std::fs::metadata(path).ok()?;
    Some(Stamp { modified: meta.modified().ok(), length: meta.len() })
}

/// What has been converted so far in this run. A patch reloads at every structural edit,
/// and decoding a long MP3 or building a wavetable each time would make every such edit wait.
static CONVERTED: Mutex<Option<HashMap<String, (Stamp, Arc<Converted>)>>> = Mutex::new(None);
const KEPT: usize = 16;

/// What is kept under `key`, if it was made from what `now` describes; otherwise `make`s
/// result, which is kept in its place. Nothing is kept of a file that cannot be described.
fn kept(key: String, now: Option<Stamp>, make: impl FnOnce() -> Result<Converted, String>) -> Result<Arc<Converted>, String> {
    {
        let cache = CONVERTED.lock().unwrap();
        if let (Some(now), Some((then, kept))) = (now, cache.as_ref().and_then(|c| c.get(&key))) {
            if *then == now {
                return Ok(kept.clone());
            }
        }
    }
    let converted = Arc::new(make()?);
    if let Some(now) = now {
        let mut cache = CONVERTED.lock().unwrap();
        let cache = cache.get_or_insert_with(HashMap::new);
        if cache.len() >= KEPT {
            cache.clear();
        }
        cache.insert(key, (now, converted.clone()));
    }
    Ok(converted)
}

/// The sound file at `path`, converted. Kept from the last time while the file has not changed.
pub fn converted(path: &str) -> Result<Arc<Converted>, String> {
    kept(path.to_string(), stamp(path), || {
        let sound = decode(path)?;
        Ok(Converted {
            rate: sound.rate,
            frames: sound.samples.len(),
            wav: wav_bytes(&sound),
            peaks: peaks(&sound.samples, PICTURE_COLUMNS),
            cycle: 0,
            picture: Vec::new(),
        })
    })
}

/// A wavetable from its cycles, as the patch folder gets it.
fn wavetable_of(cycles: &[Cycle], cycle: usize) -> Converted {
    let sound = Sound { rate: wavetable::FILE_RATE, samples: wavetable::table(cycles) };
    Converted {
        rate: sound.rate,
        frames: cycles.len().min(wavetable::MAX_FRAMES),
        wav: wav_bytes(&sound),
        peaks: Vec::new(),
        cycle,
        picture: wavetable::picture(cycles, PICTURE_FRAMES, PICTURE_POINTS),
    }
}

/// The wavetable a patch's file of sound is made from: one of the editor's own, or a sound
/// file cut into cycles. Kept from the last time, as sounds are.
pub fn wavetable(source: &Source) -> Result<Arc<Converted>, String> {
    match source {
        Source::Bank { id } => kept(format!("\0bank:{id}"), Some(BUILT_IN), || {
            let cycles = banks::cycles(id).ok_or_else(|| format!("This version of Gridelle has no wavetable called {id:?}."))?;
            Ok(wavetable_of(&cycles, 0))
        }),
        Source::Wavetable { path, cycle } => kept(format!("\0wave:{}:{path}", cycle.unwrap_or(0)), stamp(path), || {
            let sound = decode(path)?;
            // Only a WAV says how long its cycles are, and only its first megabyte is worth looking in.
            let declared = std::fs::read(path).ok().and_then(|bytes| wavetable::declared_cycle(&bytes));
            let length = wavetable::cycle_length(sound.samples.len(), *cycle, declared);
            let cycles = wavetable::cycles(&sound.samples, length, wavetable::MAX_FRAMES);
            if cycles.is_empty() {
                return Err(format!("{} is too short to be a wavetable.", file_name(path)));
            }
            Ok(wavetable_of(&cycles, length))
        }),
        Source::Sound { path } => Err(format!("{} is a sound, not a wavetable.", file_name(path))),
    }
}

/// What the editor shows of a wavetable.
pub fn wavetable_info(source: &Source) -> Result<WavetableInfo, String> {
    let table = wavetable(source)?;
    Ok(WavetableInfo { frames: table.frames, cycle: table.cycle, picture: table.picture.clone() })
}

/// What the editor shows of the sound file at `path`.
pub fn info(path: &str) -> Result<SampleInfo, String> {
    let sound = converted(path)?;
    Ok(SampleInfo { name: file_name(path), frames: sound.frames, sample_rate: sound.rate, peaks: sound.peaks.clone() })
}

/// Whether `name` is a name a patch's file of sound can have in its folder: a sample's or a wavetable's.
pub fn is_sample_name(name: &str) -> bool {
    (name.starts_with("ge-sample-") || name.starts_with("ge-wave-"))
        && name.ends_with(".wav")
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.'))
}

/// The bytes of each of a patch's files of sound, by the name it has in the patch folder.
pub fn convert_all(samples: &[SampleFile]) -> Result<Vec<(String, Arc<Converted>)>, String> {
    samples
        .iter()
        .map(|sample| {
            // A sample has a sample's name and a wavetable a wavetable's: the patch reads them differently.
            let is_sound = matches!(sample.source, Source::Sound { .. });
            if !is_sample_name(&sample.file) || sample.file.starts_with("ge-sample-") != is_sound {
                return Err(format!("invalid sample file name {:?}", sample.file));
            }
            let made = match &sample.source {
                Source::Sound { path } => converted(path)?,
                source => wavetable(source)?,
            };
            Ok((sample.file.clone(), made))
        })
        .collect()
}

/// Write a patch's sound files into its folder.
pub fn write_all(dir: &Path, samples: &[SampleFile]) -> Result<(), String> {
    for (name, sound) in convert_all(samples)? {
        std::fs::write(dir.join(&name), &sound.wav).map_err(|e| format!("{name} could not be written ({e})."))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A scratch folder with a sound of `cycles` cycles of 2048 samples in it, cycle `n` a
    /// sine at the level `n + 1` tenths. Returns the folder and the sound's path.
    fn sound_of_cycles(name: &str, cycles: usize) -> (std::path::PathBuf, String) {
        let dir = std::env::temp_dir().join(format!("gridelle-wavetables-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let samples = (0..cycles * 2048)
            .map(|i| 0.1 * (i / 2048 + 1) as f32 * (2.0 * std::f32::consts::PI * i as f32 / 2048.0).sin())
            .collect();
        let path = dir.join("cycles.wav");
        std::fs::write(&path, wav_bytes(&Sound { rate: 44_100, samples })).unwrap();
        (dir, path.to_string_lossy().into_owned())
    }

    /// The table in a wavetable's WAV: its samples, without the header.
    fn table_of(converted: &Converted) -> Vec<f32> {
        converted.wav[44..].chunks(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32767.0).collect()
    }

    #[test]
    fn makes_a_wavetable_of_the_editors_own() {
        let bank = Source::Bank { id: "basic-shapes".into() };
        let made = wavetable(&bank).unwrap();
        assert_eq!((made.frames, made.cycle, made.rate), (33, 0, wavetable::FILE_RATE));
        assert_eq!(made.wav.len(), 44 + 2 * 33 * wavetable::RECORD);
        assert_eq!(&made.wav[..4], b"RIFF");
        // Its first cycle is the sine: at the top level, 64 points of it.
        let table = table_of(&made);
        let top = &table[wavetable::offsets()[9] + 1..wavetable::offsets()[9] + 65];
        let quarter = top[16];
        assert!(quarter > 0.5 && top[0].abs() < 0.001 && (top[48] + quarter).abs() < 0.001, "a sine: {quarter} at a quarter");
        // The same bytes every time, and from the cache the second time.
        assert!(Arc::ptr_eq(&made, &wavetable(&bank).unwrap()));
        assert_eq!(made.picture.len(), PICTURE_FRAMES);
        assert!(made.picture.iter().all(|cycle| cycle.len() == PICTURE_POINTS));
        let info = wavetable_info(&bank).unwrap();
        assert_eq!((info.frames, info.cycle, info.picture.len()), (33, 0, PICTURE_FRAMES));

        let unknown = wavetable(&Source::Bank { id: "from-the-future".into() }).err().unwrap();
        assert!(unknown.contains("from-the-future"), "{unknown}");
    }

    #[test]
    fn cuts_a_sound_file_into_the_cycles_of_a_wavetable() {
        let (dir, path) = sound_of_cycles("cut", 5);
        // Five cycles of 2048, guessed from nothing but the length: more than 4096 samples.
        let guessed = wavetable(&Source::Wavetable { path: path.clone(), cycle: None }).unwrap();
        assert_eq!((guessed.frames, guessed.cycle), (5, 2048));
        assert_eq!(guessed.wav.len(), 44 + 2 * 5 * wavetable::RECORD);
        // The cycles keep their levels to each other: the last, the loudest, is at full level.
        let table = table_of(&guessed);
        let level = |frame: usize| {
            let at = frame * wavetable::RECORD + wavetable::offsets()[3] + 1;
            Cycle::from_points(&table[at..at + 2048]).sin[1]
        };
        assert!((level(4) - 1.0).abs() < 0.001 && (level(0) - 0.2).abs() < 0.001, "levels {} and {}", level(0), level(4));
        // Told another length, it is cut into that: ten cycles of 1024, each half a sine.
        let told = wavetable(&Source::Wavetable { path: path.clone(), cycle: Some(1024) }).unwrap();
        assert_eq!((told.frames, told.cycle), (10, 1024));
        // A sound shorter than the cycle it is told to have is one cycle, as long as it is.
        let whole = wavetable(&Source::Wavetable { path: path.clone(), cycle: Some(8192) }).unwrap();
        assert_eq!((whole.frames, whole.cycle), (1, 8192));

        assert!(wavetable(&Source::Wavetable { path: "/nowhere/table.wav".into(), cycle: None }).is_err());
        assert!(wavetable(&Source::Sound { path }).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn writes_wavetables_under_their_own_names_only() {
        let (dir, path) = sound_of_cycles("names", 3);
        let bank = |file: &str| SampleFile { file: file.into(), source: Source::Bank { id: "vowels".into() } };
        let cut = SampleFile { file: "ge-wave-b.wav".into(), source: Source::Wavetable { path: path.clone(), cycle: None } };
        write_all(&dir, &[bank("ge-wave-a.wav"), cut, SampleFile::sound("ge-sample-b.wav", &path)]).unwrap();
        assert_eq!(std::fs::metadata(dir.join("ge-wave-a.wav")).unwrap().len(), 44 + 2 * 33 * wavetable::RECORD as u64);
        assert_eq!(std::fs::metadata(dir.join("ge-wave-b.wav")).unwrap().len(), 44 + 2 * 3 * wavetable::RECORD as u64);
        assert_eq!(std::fs::metadata(dir.join("ge-sample-b.wav")).unwrap().len(), 44 + 2 * 3 * 2048);
        // A wavetable is not written as a sample, nor a sound as a wavetable: the patch reads them differently.
        assert!(convert_all(&[bank("ge-sample-a.wav")]).is_err());
        assert!(convert_all(&[SampleFile::sound("ge-wave-a.wav", &path)]).is_err());
        assert!(is_sample_name("ge-wave-h.wav") && !is_sample_name("ge-wave-a.pd") && !is_sample_name("ge-wavy.wav"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn reads_what_the_front_end_sends() {
        let list = r#"[
            {"file": "ge-sample-a.wav", "source": {"kind": "sound", "path": "/s/kick.wav"}},
            {"file": "ge-wave-a.wav", "source": {"kind": "wavetable", "path": "tables/growl.wav", "cycle": 1024}},
            {"file": "ge-wave-b.wav", "source": {"kind": "wavetable", "path": "/t/one.wav"}},
            {"file": "ge-wave-c.wav", "source": {"kind": "bank", "id": "glass"}}
        ]"#;
        let read: Vec<SampleFile> = serde_json::from_str(list).unwrap();
        assert_eq!(read[0], SampleFile::sound("ge-sample-a.wav", "/s/kick.wav"));
        assert_eq!(read[1].source, Source::Wavetable { path: "tables/growl.wav".into(), cycle: Some(1024) });
        assert_eq!(read[2].source, Source::Wavetable { path: "/t/one.wav".into(), cycle: None });
        assert_eq!(read[3].source, Source::Bank { id: "glass".into() });
        // A path that is not from the root is taken from a folder; the others are left.
        let placed: Vec<SampleFile> = read.into_iter().map(|file| file.within(Path::new("/repo"))).collect();
        assert_eq!(placed[1].source, Source::Wavetable { path: "/repo/tables/growl.wav".into(), cycle: Some(1024) });
        assert_eq!(placed[0], SampleFile::sound("ge-sample-a.wav", "/s/kick.wav"));
        assert_eq!(placed[3].source, Source::Bank { id: "glass".into() });
    }

    fn sound(name: &str) -> String {
        format!("{}/tests/sounds/{name}", env!("CARGO_MANIFEST_DIR"))
    }

    /// The level of the 441 Hz that every test sound is, and of everything else in it.
    fn tone_and_rest(sound: &Sound) -> (f32, f32) {
        let w = 2.0 * std::f32::consts::PI * 441.0 / sound.rate as f32;
        // The middle half: a lossy format pads its ends with silence and rings there.
        let middle = &sound.samples[sound.samples.len() / 4..sound.samples.len() * 3 / 4];
        let (mut sin, mut cos) = (0.0f64, 0.0f64);
        for (n, s) in middle.iter().enumerate() {
            sin += (*s * (w * n as f32).sin()) as f64;
            cos += (*s * (w * n as f32).cos()) as f64;
        }
        let amplitude = (2.0 * (sin * sin + cos * cos).sqrt() / middle.len() as f64) as f32;
        let power = middle.iter().map(|s| (s * s) as f64).sum::<f64>() / middle.len() as f64;
        let rest = (power - (amplitude * amplitude / 2.0) as f64).max(0.0).sqrt() as f32;
        (amplitude, rest)
    }

    #[test]
    fn decodes_every_format_to_the_same_mono_sound() {
        // ffmpeg's sine source is an eighth of full scale: 0.125. The Ogg file is in stereo,
        // as ffmpeg's Vorbis encoder insists, each channel 3 dB down; mixed to one, so is the tone.
        for (name, rate, exact, level) in [
            ("tone-16.wav", 44_100, true, 0.125),
            ("tone-24.wav", 44_100, true, 0.125),
            ("tone-8.wav", 44_100, true, 0.125),
            ("tone-32.wav", 44_100, true, 0.125),
            ("tone-float.wav", 44_100, true, 0.125),
            ("tone-48k.wav", 48_000, true, 0.125),
            ("tone.aiff", 44_100, true, 0.125),
            ("tone.flac", 44_100, true, 0.125),
            // The MP3 encoder turned it down by 0.45 dB: ffmpeg's own decoder measures the same.
            ("tone.mp3", 44_100, false, 0.1188),
            ("tone.ogg", 44_100, false, 0.125 * std::f32::consts::FRAC_1_SQRT_2),
        ] {
            let decoded = decode(&sound(name)).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(decoded.rate, rate, "{name}: its own rate");
            let quarter_second = rate as usize / 4;
            if exact {
                assert_eq!(decoded.samples.len(), quarter_second, "{name}: a quarter of a second");
            } else {
                // A lossy format pads its ends.
                assert!(decoded.samples.len().abs_diff(quarter_second) < 3000, "{name}: about a quarter of a second, got {}", decoded.samples.len());
            }
            let (tone, rest) = tone_and_rest(&decoded);
            assert!((tone - level).abs() < 0.004, "{name}: the tone at {level}, got {tone}");
            // 8 bits are coarse, and the lossy formats lose something.
            // (The measure itself is good to about 0.002: the stretch is not a whole number of cycles.)
            let allowed = if name == "tone-8.wav" || !exact { 0.01 } else { 0.003 };
            assert!(rest < allowed, "{name}: nothing but the tone, got {rest}");
        }
    }

    #[test]
    fn mixes_channels_to_one() {
        // Left and right in step: the same sound (ffmpeg put the tone in each channel 3 dB
        // down). Left and right opposed: silence.
        let (tone, _) = tone_and_rest(&decode(&sound("tone-stereo.wav")).unwrap());
        assert!((tone - 0.125 * std::f32::consts::FRAC_1_SQRT_2).abs() < 0.001, "two channels in step give the tone, got {tone}");
        let opposed = decode(&sound("tone-stereo-opposed.wav")).unwrap();
        assert!(opposed.samples.iter().all(|s| s.abs() < 1e-4), "two channels opposed cancel");
    }

    #[test]
    fn decodes_two_channels_apart() {
        // The opposed file, which mixed to one is silence, keeps its two sides.
        let opposed = decode_stereo(&sound("tone-stereo-opposed.wav")).unwrap();
        let mono = decode(&sound("tone-stereo-opposed.wav")).unwrap();
        assert_eq!((opposed.rate, opposed.samples.len()), (mono.rate, mono.samples.len() * 2));
        let (left, right): (Vec<f32>, Vec<f32>) = opposed.samples.chunks(2).map(|f| (f[0], f[1])).unzip();
        assert!(left.iter().any(|s| s.abs() > 0.05), "the left side has the tone");
        assert!(left.iter().zip(&right).all(|(l, r)| (l + r).abs() < 1e-4), "the right side is the left upside down");
        // A mono file is the same on both sides.
        let tone = decode_stereo(&sound("tone-16.wav")).unwrap();
        assert!(tone.samples.chunks(2).all(|f| f[0] == f[1]));
        assert_eq!(tone.samples.len(), decode(&sound("tone-16.wav")).unwrap().samples.len() * 2);
    }

    #[test]
    fn writes_a_wav_that_it_reads_back_the_same() {
        let original = Sound { rate: 22_050, samples: (0..1000).map(|i| ((i as f32) / 500.0 - 1.0) * 0.9).collect() };
        let bytes = wav_bytes(&original);
        assert_eq!(bytes.len(), 44 + 2000, "a 44 byte header and two bytes a sample");
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(u16::from_le_bytes([bytes[22], bytes[23]]), 1, "one channel");
        assert_eq!(u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]), 22_050);
        assert_eq!(u16::from_le_bytes([bytes[34], bytes[35]]), 16, "16 bits");
        let path = std::env::temp_dir().join(format!("gridelle-samples-test-{}.wav", std::process::id()));
        std::fs::write(&path, &bytes).unwrap();
        let back = decode(path.to_str().unwrap()).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert_eq!(back.rate, 22_050);
        assert_eq!(back.samples.len(), 1000);
        for (a, b) in original.samples.iter().zip(&back.samples) {
            assert!((a - b).abs() < 2.0 / 32768.0, "within two 16-bit steps: {a} against {b}");
        }
        // Louder than full scale is clipped, not wrapped round.
        let loud = wav_bytes(&Sound { rate: 44_100, samples: vec![2.0, -2.0] });
        assert_eq!(&loud[44..], [0xff, 0x7f, 0x01, 0x80]);
    }

    #[test]
    fn says_what_is_wrong_with_a_file_it_cannot_read() {
        let missing = decode("/nowhere/kick.wav").unwrap_err();
        assert!(missing.starts_with("kick.wav is not where the patch expects it"), "{missing}");
        let text = decode(&sound("not-a-sound.wav")).unwrap_err();
        assert!(text.starts_with("not-a-sound.wav could not be read as a sound file"), "{text}");
    }

    #[test]
    fn describes_a_sound_for_the_editor_and_keeps_the_conversion() {
        let path = sound("tone-16.wav");
        let described = info(&path).unwrap();
        assert_eq!((described.name.as_str(), described.frames, described.sample_rate), ("tone-16.wav", 11_025, 44_100));
        assert_eq!(described.peaks.len(), PICTURE_COLUMNS * 2);
        assert!(described.peaks.iter().all(|v| v.abs() <= 0.126), "the picture is within the tone's level");
        assert!(described.peaks.iter().any(|v| *v > 0.12) && described.peaks.iter().any(|v| *v < -0.12), "and reaches it");
        // A second asking gives the same conversion, not a new one.
        assert!(Arc::ptr_eq(&converted(&path).unwrap(), &converted(&path).unwrap()));
        // A very short sound has a column for each sample.
        assert_eq!(peaks(&[0.5, -0.5, 0.25], 256), [0.5, 0.5, -0.5, -0.5, 0.25, 0.25]);
    }

    #[test]
    fn writes_a_patchs_sounds_under_the_names_the_patch_uses() {
        let dir = std::env::temp_dir().join(format!("gridelle-samples-write-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let samples = [SampleFile::sound("ge-sample-c.wav", &sound("tone.flac"))];
        write_all(&dir, &samples).unwrap();
        let written = decode(dir.join("ge-sample-c.wav").to_str().unwrap()).unwrap();
        assert_eq!((written.rate, written.samples.len()), (44_100, 11_025));
        // A name that could leave the folder, or is not a sample's, is refused.
        for bad in ["../ge-sample-a.wav", "main.pd", "ge-sample-a.wav/x"] {
            assert!(write_all(&dir, &[SampleFile::sound(bad, &sound("tone.flac"))]).is_err(), "{bad}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
