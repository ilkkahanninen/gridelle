//! Recording what the preview plays: a take, written to a WAV file while it is recorded, so
//! that a long one never sits in memory. The audio callback pushes each frame (left, right)
//! into a ring and never waits; a thread of the take's own drains the ring into the file as
//! 24-bit PCM and keeps what the picture of it needs. A take ends when the callback lets go
//! of its end of the ring, or at the length limit, where the writer lets go of its own.

use std::fs::File;
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde::Serialize;

use super::pd::Atom;

/// The longest a take can be: an hour, about 950 MB at 44.1 kHz. It stops there by itself.
pub const MAX_SECONDS: u64 = 3600;

/// Samples (left and right interleaved) the ring holds: about 3 s at 44.1 kHz, for a disk
/// that stalls for a moment.
const RING: usize = 1 << 18;

/// How often the writer drains the ring.
const DRAIN_EVERY: Duration = Duration::from_millis(20);

/// Frames to a pair of lowest and highest sample that the picture is made from.
const CHUNK_FRAMES: usize = 256;

/// Pairs of lowest and highest sample that the take's picture is drawn from.
const PICTURE_COLUMNS: usize = 256;

/// The largest value of a 24-bit sample.
const FULL_SCALE: f32 = 8_388_607.0;

const BYTES_PER_FRAME: u64 = 6;

/// What the editor shows of a finished take.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeInfo {
    pub seconds: f64,
    /// Lowest and highest of each column of its picture, left and right mixed.
    pub peaks: Vec<f32>,
    /// It stopped by itself, at `MAX_SECONDS`.
    pub limited: bool,
    /// Time missing from it because the writer fell behind and the ring was full.
    pub lost_ms: f64,
}

/// A finished take: its file, and what the editor shows of it.
pub struct Take {
    pub path: PathBuf,
    pub info: TakeInfo,
}

/// What the writer thread leaves.
struct Written {
    frames: u64,
    peaks: Vec<f32>,
    limited: bool,
}

/// A take being recorded: its writer, and how far it has got.
pub struct Recording {
    writer: JoinHandle<Result<Written, String>>,
    frames: Arc<AtomicU64>,
    stopped: Arc<AtomicBool>,
    path: PathBuf,
    rate: u32,
}

impl Recording {
    /// Start a take at `path`, `rate` Hz, of at most `max_frames`. Returns it, and the end of
    /// the ring the audio callback pushes frames into (`push_frame`) until it drops it.
    pub fn start(path: PathBuf, rate: u32, max_frames: u64) -> Result<(Recording, rtrb::Producer<f32>), String> {
        let file = File::create(&path).map_err(|e| format!("The take could not be written ({e})."))?;
        let (producer, consumer) = rtrb::RingBuffer::<f32>::new(RING);
        let frames = Arc::new(AtomicU64::new(0));
        let stopped = Arc::new(AtomicBool::new(false));
        let writer = {
            let (frames, stopped) = (frames.clone(), stopped.clone());
            thread::Builder::new()
                .name("recorder".into())
                .spawn(move || {
                    let written = write(file, consumer, rate, max_frames, &frames);
                    stopped.store(true, Ordering::Relaxed);
                    written
                })
                .map_err(|e| e.to_string())?
        };
        Ok((Recording { writer, frames, stopped, path, rate }, producer))
    }

    /// How long the take is so far.
    pub fn seconds(&self) -> f64 {
        self.frames.load(Ordering::Relaxed) as f64 / self.rate as f64
    }

    /// It stopped by itself: at its limit, or because the file could not be written.
    pub fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Relaxed)
    }

    /// Wait for the writer to finish the file and say what the take is. The producer must
    /// have been dropped first, or this waits for ever. `lost` is the frames the callback
    /// could not push.
    pub fn finish(self, lost: u64) -> Result<Take, String> {
        let written = self.writer.join().map_err(|_| "The recorder failed.".to_string())??;
        let info = TakeInfo {
            seconds: written.frames as f64 / self.rate as f64,
            peaks: reduce(&written.peaks, PICTURE_COLUMNS),
            limited: written.limited,
            lost_ms: lost as f64 * 1000.0 / self.rate as f64,
        };
        Ok(Take { path: self.path, info })
    }
}

/// Push a frame into a take's ring, both sides or neither, so that left and right never
/// swap places. False when there is no room: the frame is lost.
pub fn push_frame(producer: &mut rtrb::Producer<f32>, left: f32, right: f32) -> bool {
    if producer.slots() < 2 {
        return false;
    }
    let _ = producer.push(left);
    let _ = producer.push(right);
    true
}

/// A message that starts a take waiting for a key: a key going down (`notes` with a velocity).
pub fn is_note_on(recv: &str, atoms: &[Atom]) -> bool {
    recv == "notes" && matches!(atoms.get(1), Some(Atom::Float(velocity)) if *velocity > 0.0)
}

/// The writer thread: the ring into the file until the callback lets go or the limit is reached.
fn write(file: File, mut ring: rtrb::Consumer<f32>, rate: u32, max_frames: u64, progress: &AtomicU64) -> Result<Written, String> {
    let failed = |e: std::io::Error| format!("The take could not be written ({e}).");
    let mut out = BufWriter::with_capacity(1 << 16, file);
    out.write_all(&wav_header(rate, 0)).map_err(failed)?;
    let mut frames = 0u64;
    let mut peaks = Vec::new();
    let mut chunk = (f32::MAX, f32::MIN, 0usize);
    let mut bytes = Vec::new();
    let mut limited = false;
    loop {
        // Asked before the samples are counted: what was pushed before the producer went is counted.
        let abandoned = ring.is_abandoned();
        // Whole frames only: the callback may be between a frame's left and right.
        let room = ((max_frames - frames) * 2).min(usize::MAX as u64) as usize;
        let n = (ring.slots() & !1).min(room);
        if n > 0 {
            let read = ring.read_chunk(n).map_err(|e| e.to_string())?;
            let (first, second) = read.as_slices();
            bytes.clear();
            let mut left = None;
            for &sample in first.iter().chain(second) {
                bytes.extend_from_slice(&(((sample.clamp(-1.0, 1.0)) * FULL_SCALE).round() as i32).to_le_bytes()[..3]);
                match left.take() {
                    None => left = Some(sample),
                    Some(l) => {
                        let mixed = (l + sample) * 0.5;
                        chunk = (chunk.0.min(mixed), chunk.1.max(mixed), chunk.2 + 1);
                        if chunk.2 == CHUNK_FRAMES {
                            peaks.extend([chunk.0, chunk.1]);
                            chunk = (f32::MAX, f32::MIN, 0);
                        }
                    }
                }
            }
            read.commit_all();
            out.write_all(&bytes).map_err(failed)?;
            frames += n as u64 / 2;
            progress.store(frames, Ordering::Relaxed);
        }
        if frames >= max_frames {
            limited = true;
            break;
        }
        if abandoned && ring.slots() < 2 {
            break;
        }
        if n == 0 {
            thread::sleep(DRAIN_EVERY);
        }
    }
    // The callback sees the ring let go of and pushes no more.
    drop(ring);
    if chunk.2 > 0 {
        peaks.extend([chunk.0, chunk.1]);
    }
    out.seek(SeekFrom::Start(0)).map_err(failed)?;
    out.write_all(&wav_header(rate, frames)).map_err(failed)?;
    out.flush().map_err(failed)?;
    Ok(Written { frames, peaks, limited })
}

/// The header of a stereo, 24-bit PCM WAV of `frames` frames.
fn wav_header(rate: u32, frames: u64) -> [u8; 44] {
    let data = (frames * BYTES_PER_FRAME).min(u32::MAX as u64 - 36) as u32;
    let mut header = [0u8; 44];
    let fields: [&[u8]; 13] = [
        b"RIFF",
        &(36 + data).to_le_bytes(),
        b"WAVEfmt ",
        &16u32.to_le_bytes(),
        &1u16.to_le_bytes(), // PCM
        &2u16.to_le_bytes(), // two channels
        &rate.to_le_bytes(),
        &(rate * BYTES_PER_FRAME as u32).to_le_bytes(),
        &(BYTES_PER_FRAME as u16).to_le_bytes(),
        &24u16.to_le_bytes(),
        b"data",
        &data.to_le_bytes(),
        &[],
    ];
    let mut at = 0;
    for field in fields {
        header[at..at + field.len()].copy_from_slice(field);
        at += field.len();
    }
    header
}

/// Pairs of lowest and highest sample brought down to at most `columns` pairs, each the
/// lowest and highest of the pairs it covers.
fn reduce(pairs: &[f32], columns: usize) -> Vec<f32> {
    let n = pairs.len() / 2;
    let columns = columns.min(n);
    let mut picture = Vec::with_capacity(columns * 2);
    for column in 0..columns {
        let part = &pairs[column * n / columns * 2..(column + 1) * n / columns * 2];
        let low = part.iter().step_by(2).fold(f32::MAX, |m, s| m.min(*s));
        let high = part.iter().skip(1).step_by(2).fold(f32::MIN, |m, s| m.max(*s));
        picture.extend([low, high]);
    }
    picture
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::samples;

    fn temp_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("gridelle-recorder-test-{}-{name}.wav", std::process::id()))
    }

    #[test]
    fn writes_what_it_is_given_as_a_24_bit_stereo_wav() {
        let path = temp_path("round-trip");
        let rate = 48_000;
        let (recording, mut producer) = Recording::start(path.clone(), rate, rate as u64 * 10).unwrap();
        let frames = 5_000;
        let at = |n: usize| (n as f32 / frames as f32) * 2.0 - 1.0;
        for n in 0..frames {
            assert!(push_frame(&mut producer, at(n), -at(n) * 0.5));
        }
        drop(producer);
        let take = recording.finish(0).unwrap();
        assert!((take.info.seconds - frames as f64 / rate as f64).abs() < 1e-9);
        assert!(!take.info.limited);
        assert_eq!(take.info.lost_ms, 0.0);

        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(bytes.len(), 44 + frames * 6, "the header and three bytes a side");
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize, bytes.len() - 8);
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()) as usize, frames * 6);
        assert_eq!(u16::from_le_bytes(bytes[34..36].try_into().unwrap()), 24);

        let sound = samples::decode_stereo(path.to_str().unwrap()).unwrap();
        assert_eq!(sound.rate, rate);
        assert_eq!(sound.samples.len(), frames * 2);
        let worst = (0..frames)
            .flat_map(|n| [(sound.samples[n * 2] - at(n)).abs(), (sound.samples[n * 2 + 1] + at(n) * 0.5).abs()])
            .fold(0.0f32, f32::max);
        assert!(worst < 2.0 / FULL_SCALE, "within a step of 24 bits, got {worst}");

        // The picture: the mixed signal, a quarter of the ramp, rising across it.
        assert_eq!(take.info.peaks.len(), 2 * frames.div_ceil(CHUNK_FRAMES));
        assert!(take.info.peaks[0] < -0.24 && *take.info.peaks.last().unwrap() > 0.24, "{:?}", &take.info.peaks[..4]);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn stops_by_itself_at_its_limit() {
        let path = temp_path("limit");
        let (recording, mut producer) = Recording::start(path.clone(), 1000, 300).unwrap();
        for n in 0..1000 {
            push_frame(&mut producer, n as f32 / 1000.0, 0.0);
        }
        for _ in 0..200 {
            if recording.stopped() {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert!(recording.stopped(), "it stops without the producer being dropped");
        assert!(producer.is_abandoned(), "and lets go of the ring, so the callback pushes no more");
        let take = recording.finish(0).unwrap();
        assert!(take.info.limited);
        assert!((take.info.seconds - 0.3).abs() < 1e-9);
        assert_eq!(std::fs::metadata(&path).unwrap().len(), 44 + 300 * 6);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_frame_that_does_not_fit_is_lost_whole() {
        let (mut producer, mut consumer) = rtrb::RingBuffer::<f32>::new(5);
        assert!(push_frame(&mut producer, 1.0, -1.0));
        assert!(push_frame(&mut producer, 2.0, -2.0));
        assert!(!push_frame(&mut producer, 3.0, -3.0), "one place left: no room for a frame");
        assert_eq!(consumer.pop(), Ok(1.0));
        assert!(push_frame(&mut producer, 4.0, -4.0));
        let rest: Vec<f32> = std::iter::from_fn(|| consumer.pop().ok()).collect();
        assert_eq!(rest, [-1.0, 2.0, -2.0, 4.0, -4.0], "left and right stay in their places");
    }

    #[test]
    fn a_key_going_down_starts_a_waiting_take() {
        let float = Atom::Float;
        assert!(is_note_on("notes", &[float(60.0), float(100.0)]));
        assert!(!is_note_on("notes", &[float(60.0), float(0.0)]), "a key let go of");
        assert!(!is_note_on("knob1", &[float(0.5), float(1.0)]));
        assert!(!is_note_on("notes", &[float(60.0)]));
    }

    #[test]
    fn reduces_a_picture_to_its_columns() {
        let pairs = [-1.0, 1.0, -0.5, 0.25, -0.1, 0.1, -0.2, 0.9];
        assert_eq!(reduce(&pairs, 2), [-1.0, 1.0, -0.2, 0.9]);
        assert_eq!(reduce(&pairs, 10), pairs, "no more columns than pairs");
        assert!(reduce(&[], 4).is_empty());
    }
}
