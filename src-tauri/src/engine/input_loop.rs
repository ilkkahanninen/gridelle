//! A sound that plays into the preview's audio input over and over, in place of a device:
//! to hear what a patch does to an instrument (the Devices pane). It is decoded and brought
//! to the engine's rate before the audio callback gets it; the callback only reads it, and
//! what the pane changes while it plays (level, a restart) reaches it through atomics.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;

use serde::Serialize;

use crate::samples;

/// Pairs of lowest and highest sample that the pane draws the loop from.
const PICTURE_COLUMNS: usize = 256;

/// How fast a change of level is followed, per sample: a few milliseconds, with no click.
const LEVEL_GLIDE: f32 = 0.002;

/// A loop as the input plays it: left and right interleaved, at the engine's rate.
pub struct LoopSound {
    pub samples: Vec<f32>,
    pub frames: usize,
}

/// What the Devices pane shows of a loop.
#[derive(Debug, Clone, Serialize)]
pub struct LoopInfo {
    pub name: String,
    pub seconds: f64,
    /// Lowest and highest of each column of its picture, left and right mixed.
    pub peaks: Vec<f32>,
}

impl LoopSound {
    /// Read a sound file (any the sample modules read) and bring it to `rate`.
    pub fn load(path: &str, rate: u32) -> Result<(LoopSound, LoopInfo), String> {
        let sound = samples::decode_stereo(path)?;
        let samples = resample(&sound.samples, sound.rate, rate);
        let frames = samples.len() / 2;
        let mixed: Vec<f32> = samples.chunks(2).map(|frame| (frame[0] + frame[1]) * 0.5).collect();
        let name = std::path::Path::new(path).file_name().map_or_else(|| path.to_string(), |n| n.to_string_lossy().into_owned());
        let info = LoopInfo { name, seconds: frames as f64 / rate as f64, peaks: samples::peaks(&mixed, PICTURE_COLUMNS) };
        Ok((LoopSound { samples, frames }, info))
    }
}

/// Two channels, interleaved, at `from` Hz brought to `to` Hz: each new frame on the straight
/// line between the two it falls between. The frame after the last is the first, as in a
/// loop, so that the seam stays a seam and not a jump.
pub fn resample(samples: &[f32], from: u32, to: u32) -> Vec<f32> {
    let frames = samples.len() / 2;
    if from == to || from == 0 || to == 0 || frames < 2 {
        return samples[..frames * 2].to_vec();
    }
    let out_frames = ((frames as u64 * to as u64) / from as u64).max(1) as usize;
    let step = from as f64 / to as f64;
    let mut out = Vec::with_capacity(out_frames * 2);
    for n in 0..out_frames {
        let at = n as f64 * step;
        let i = (at as usize).min(frames - 1);
        let fraction = (at - i as f64) as f32;
        let j = (i + 1) % frames;
        for side in 0..2 {
            let (a, b) = (samples[i * 2 + side], samples[j * 2 + side]);
            out.push(a + (b - a) * fraction);
        }
    }
    out
}

/// What the pane sets and reads while a loop plays. Atomics: the audio callback must not wait.
pub struct LoopControl {
    /// The level, as the bits of an f32.
    level: AtomicU32,
    restart: AtomicBool,
    /// Where the loop is, in frames, and how long the one playing is (0: none).
    frame: AtomicU64,
    frames: AtomicU64,
}

impl Default for LoopControl {
    fn default() -> Self {
        LoopControl { level: AtomicU32::new(1.0f32.to_bits()), restart: AtomicBool::new(false), frame: AtomicU64::new(0), frames: AtomicU64::new(0) }
    }
}

impl LoopControl {
    pub fn set_level(&self, level: f32) {
        self.level.store(level.clamp(0.0, 4.0).to_bits(), Ordering::Relaxed);
    }

    fn level(&self) -> f32 {
        f32::from_bits(self.level.load(Ordering::Relaxed))
    }

    /// Start the loop again from its beginning, at the next block.
    pub fn restart(&self) {
        self.restart.store(true, Ordering::Relaxed);
    }

    /// How far through the loop playing it is, 0 to 1; 0 when none plays.
    pub fn position(&self) -> f32 {
        let frames = self.frames.load(Ordering::Relaxed);
        if frames == 0 {
            0.0
        } else {
            self.frame.load(Ordering::Relaxed) as f32 / frames as f32
        }
    }

    /// No loop plays: its place is no longer shown.
    pub fn stopped(&self) {
        self.frames.store(0, Ordering::Relaxed);
    }
}

/// The audio callback's side of a loop: where it is, and the level it is at.
pub struct LoopReader {
    sound: Arc<LoopSound>,
    frame: usize,
    gain: f32,
}

impl LoopReader {
    pub fn new(sound: Arc<LoopSound>, control: &LoopControl) -> LoopReader {
        LoopReader { sound, frame: 0, gain: control.level() }
    }

    /// Fill `block` (left and right interleaved) with what comes next of the loop, round
    /// from its end to its start, at the level the pane has set.
    pub fn next_block(&mut self, block: &mut [f32], control: &LoopControl) {
        let frames = self.sound.frames;
        if frames == 0 {
            block.fill(0.0);
            return;
        }
        if control.restart.swap(false, Ordering::Relaxed) {
            self.frame = 0;
        }
        let target = control.level();
        for out in block.chunks_mut(2) {
            self.gain += (target - self.gain) * LEVEL_GLIDE;
            let at = self.frame * 2;
            out[0] = self.sound.samples[at] * self.gain;
            if let Some(right) = out.get_mut(1) {
                *right = self.sound.samples[at + 1] * self.gain;
            }
            self.frame += 1;
            if self.frame == frames {
                self.frame = 0;
            }
        }
        control.frame.store(self.frame as u64, Ordering::Relaxed);
        control.frames.store(frames as u64, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A loop of `frames` frames whose left side counts up and right side counts down.
    fn counting(frames: usize) -> Arc<LoopSound> {
        let samples = (0..frames).flat_map(|n| [n as f32, -(n as f32)]).collect();
        Arc::new(LoopSound { samples, frames })
    }

    #[test]
    fn plays_round_from_its_end_to_its_start() {
        let control = LoopControl::default();
        let mut reader = LoopReader::new(counting(5), &control);
        let mut block = vec![0.0f32; 8 * 2];
        reader.next_block(&mut block, &control);
        let left: Vec<f32> = block.iter().step_by(2).copied().collect();
        assert_eq!(left, [0.0, 1.0, 2.0, 3.0, 4.0, 0.0, 1.0, 2.0]);
        assert_eq!(block[1], 0.0);
        assert_eq!(block[3], -1.0, "the right side is its own");
        // It goes on from where it was, and says where that is.
        reader.next_block(&mut block, &control);
        assert_eq!(block[0], 3.0);
        assert!((control.position() - 1.0 / 5.0).abs() < 1e-6, "at frame 1 of 5 after 16 frames, got {}", control.position());
    }

    #[test]
    fn starts_again_when_asked() {
        let control = LoopControl::default();
        let mut reader = LoopReader::new(counting(100), &control);
        let mut block = vec![0.0f32; 10 * 2];
        reader.next_block(&mut block, &control);
        control.restart();
        reader.next_block(&mut block, &control);
        assert_eq!(block[0], 0.0, "the block after a restart starts at the loop's start");
        reader.next_block(&mut block, &control);
        assert_eq!(block[0], 10.0, "and a restart is done once");
    }

    #[test]
    fn glides_to_a_new_level() {
        let control = LoopControl::default();
        let sound = Arc::new(LoopSound { samples: vec![1.0; 2 * 4096], frames: 4096 });
        let mut reader = LoopReader::new(sound, &control);
        let mut block = vec![0.0f32; 4096 * 2];
        control.set_level(0.5);
        reader.next_block(&mut block, &control);
        assert!(block[0] > 0.99, "no jump at the first sample, got {}", block[0]);
        assert!((block[block.len() - 2] - 0.5).abs() < 0.01, "at the new level after a few ms, got {}", block[block.len() - 2]);
        assert!(block.chunks(2).all(|f| f[0] == f[1]), "both sides alike");
    }

    #[test]
    fn brings_a_sound_to_the_engine_rate() {
        // A 441 Hz sine at 48 kHz, brought to 44.1 kHz: as long a time, at the same pitch.
        let from = 48_000;
        let samples: Vec<f32> = (0..48_000).flat_map(|n| {
            let s = (2.0 * std::f64::consts::PI * 441.0 * n as f64 / from as f64).sin() as f32;
            [s, -s]
        }).collect();
        let out = resample(&samples, from, 44_100);
        assert_eq!(out.len(), 44_100 * 2);
        let left: Vec<f32> = out.iter().step_by(2).copied().collect();
        let rises = left.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count();
        assert!((440..=442).contains(&rises), "a second of 441 Hz rises 441 times, got {rises}");
        let worst = left.iter().enumerate().map(|(n, s)| (s - (2.0 * std::f64::consts::PI * 441.0 * n as f64 / 44_100.0).sin() as f32).abs()).fold(0.0f32, f32::max);
        assert!(worst < 0.01, "on the line between neighbours, a sine stays a sine: {worst}");
        assert!(out.chunks(2).all(|f| (f[0] + f[1]).abs() < 1e-6), "each side brought alike");
        // The same rate is the sound itself.
        assert_eq!(resample(&samples[..20], from, from), samples[..20].to_vec());
    }
}
