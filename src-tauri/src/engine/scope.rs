//! What the scopes show: the latest stretch of each signal a Scope module taps.
//!
//! The audio callback writes every sample of every scope channel; a command from the UI
//! reads a window of one scope, both its inputs, reduced to the columns of the picture.
//! Neither waits for the other: the samples are atomics, and a reader that is overtaken by
//! the writer gets a few samples from the wrong lap, which a moving picture does not show.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

/// Scope modules a patch can show at once.
pub const SLOTS: usize = 8;

/// The inputs of a Scope module, each a channel of its own.
pub const INPUTS: usize = 2;

/// The extra output channels Pd is given: the first input of every scope, then the second
/// of every scope (`host.pd`). Input `i` of scope slot `s` is channel `i * SLOTS + s`.
pub const CHANNELS: usize = SLOTS * INPUTS;

/// Samples kept for each channel, a power of two: nearly six seconds at 44.1 kHz.
const CAPACITY: usize = 1 << 18;

/// The longest window that can be asked for. A triggered window looks back twice its length.
pub const MAX_WINDOW: usize = CAPACITY / 2;

pub struct ScopeStore {
    channels: Vec<Vec<AtomicU32>>,
    /// Frames written so far. Frame `n` is at index `n % CAPACITY` of every channel.
    written: AtomicU64,
}

impl Default for ScopeStore {
    fn default() -> Self {
        Self::new()
    }
}

impl ScopeStore {
    pub fn new() -> ScopeStore {
        let channel = || (0..CAPACITY).map(|_| AtomicU32::new(0)).collect();
        ScopeStore { channels: (0..CHANNELS).map(|_| channel()).collect(), written: AtomicU64::new(0) }
    }

    /// Add one frame: a sample for each channel. Called from the audio callback only.
    pub fn write(&self, frame: &[f32]) {
        let at = self.written.load(Ordering::Relaxed);
        let index = (at as usize) & (CAPACITY - 1);
        for (channel, sample) in self.channels.iter().zip(frame) {
            channel[index].store(sample.to_bits(), Ordering::Relaxed);
        }
        self.written.store(at + 1, Ordering::Release);
    }

    /// The last `count` samples of each input of a scope slot, oldest first, all ending at
    /// the same frame. Shorter while less has been written; none for a slot there is not.
    fn latest(&self, slot: usize, count: usize) -> Vec<Vec<f32>> {
        if slot >= SLOTS {
            return Vec::new();
        }
        let end = self.written.load(Ordering::Acquire);
        let count = (count.min(CAPACITY) as u64).min(end);
        (0..INPUTS)
            .map(|input| {
                let samples = &self.channels[input * SLOTS + slot];
                (end - count..end)
                    .map(|n| f32::from_bits(samples[(n as usize) & (CAPACITY - 1)].load(Ordering::Relaxed)))
                    .collect()
            })
            .collect()
    }

    /// A window of `length` samples of a scope slot as, for each of its inputs, `columns`
    /// pairs of (lowest, highest), left to right, for drawing. Both inputs show the same
    /// stretch of time. With `trigger` the window starts where the first input last rose
    /// through its middle, or the second when the first has nothing to trigger on, so that
    /// a steady wave stands still; otherwise it is the latest `length` samples. Empty for a
    /// slot there is not.
    pub fn picture(&self, slot: usize, length: usize, columns: usize, trigger: bool) -> Vec<Vec<f32>> {
        let length = length.clamp(1, MAX_WINDOW);
        let recent = self.latest(slot, if trigger { length * 2 } else { length });
        let Some(first) = recent.first() else { return Vec::new() };
        let latest = first.len().saturating_sub(length);
        let start = if trigger { recent.iter().find_map(|samples| trigger_point(samples, length)).unwrap_or(latest) } else { latest };
        recent.iter().map(|samples| columns_of(&samples[start..(start + length).min(samples.len())], columns)).collect()
    }
}

/// Where a window of `length` samples should start in `samples` so that it begins on the
/// last rise through the middle of the signal that still leaves room for the whole window.
/// None when there is no such rise.
fn trigger_point(samples: &[f32], length: usize) -> Option<usize> {
    let latest = samples.len().saturating_sub(length);
    let (low, high) = samples.iter().fold((f32::MAX, f32::MIN), |(lo, hi), s| (lo.min(*s), hi.max(*s)));
    // A flat line has nothing to trigger on, and noise this small should not be chased.
    if !(high - low > 1e-4) {
        return None;
    }
    let middle = (low + high) / 2.0;
    (1..=latest).rev().find(|&i| samples[i - 1] < middle && samples[i] >= middle)
}

/// `samples` reduced to `columns` pairs of (lowest, highest). Fewer when there are fewer
/// samples than columns: then each sample is a column of its own.
fn columns_of(samples: &[f32], columns: usize) -> Vec<f32> {
    if samples.is_empty() {
        return Vec::new();
    }
    let columns = columns.clamp(1, samples.len());
    let mut picture = Vec::with_capacity(columns * 2);
    for column in 0..columns {
        let from = column * samples.len() / columns;
        let to = ((column + 1) * samples.len() / columns).max(from + 1).min(samples.len());
        let (low, high) = samples[from..to].iter().fold((f32::MAX, f32::MIN), |(lo, hi), s| (lo.min(*s), hi.max(*s)));
        picture.extend([low, high]);
    }
    picture
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A store with `samples` written to `channel` and silence to the others.
    fn store_with(channel: usize, samples: impl Iterator<Item = f32>) -> ScopeStore {
        let store = ScopeStore::new();
        let mut frame = [0.0f32; CHANNELS];
        for sample in samples {
            frame[channel] = sample;
            store.write(&frame);
        }
        store
    }

    /// What a scope slot's first input shows.
    fn first(store: &ScopeStore, slot: usize, length: usize, columns: usize, trigger: bool) -> Vec<f32> {
        store.picture(slot, length, columns, trigger).into_iter().next().unwrap_or_default()
    }

    #[test]
    fn gives_the_latest_samples_of_the_slot_asked_for() {
        let store = store_with(2, (0..1000).map(|n| n as f32));
        assert_eq!(first(&store, 2, 4, 4, false), [996.0, 996.0, 997.0, 997.0, 998.0, 998.0, 999.0, 999.0]);
        // Another slot got silence, and a slot that does not exist gives nothing.
        assert_eq!(first(&store, 3, 2, 2, false), [0.0, 0.0, 0.0, 0.0]);
        assert_eq!(store.picture(SLOTS, 4, 4, false), Vec::<Vec<f32>>::new());
    }

    #[test]
    fn reduces_a_window_to_the_lowest_and_highest_of_each_column() {
        let store = store_with(0, (0..100).map(|n| n as f32));
        // The last 100 samples in 4 columns of 25.
        assert_eq!(first(&store, 0, 100, 4, false), [0.0, 24.0, 25.0, 49.0, 50.0, 74.0, 75.0, 99.0]);
        // More columns than samples: one column for each sample.
        assert_eq!(first(&store, 0, 3, 512, false), [97.0, 97.0, 98.0, 98.0, 99.0, 99.0]);
    }

    #[test]
    fn has_less_to_show_until_enough_has_been_written() {
        let store = store_with(0, [1.0, 2.0, 3.0].into_iter());
        assert_eq!(first(&store, 0, 100, 100, false), [1.0, 1.0, 2.0, 2.0, 3.0, 3.0]);
        assert_eq!(first(&ScopeStore::new(), 0, 100, 100, true), Vec::<f32>::new());
    }

    #[test]
    fn keeps_going_round_when_more_than_its_capacity_has_been_written() {
        let store = store_with(0, (0..CAPACITY + 10).map(|n| n as f32));
        let picture = first(&store, 0, 2, 2, false);
        assert_eq!(picture, [(CAPACITY + 8) as f32, (CAPACITY + 8) as f32, (CAPACITY + 9) as f32, (CAPACITY + 9) as f32]);
    }

    #[test]
    fn starts_a_triggered_window_where_the_wave_rises_through_its_middle() {
        // A sine with a period of 100 samples, stopped at different points of its cycle: the
        // window always starts at the same point of the wave.
        let sine = |n: usize| (2.0 * std::f32::consts::PI * n as f32 / 100.0).sin();
        for stop in [1000, 1013, 1049, 1077] {
            let store = store_with(0, (0..stop).map(sine));
            let picture = first(&store, 0, 200, 200, true);
            assert_eq!(picture.len(), 400);
            assert!(picture[0].abs() < 0.07 && picture[2] > picture[0], "stopped at {stop}: starts at {} then {}", picture[0], picture[2]);
        }
        // A signal that never crosses zero is triggered on its own middle.
        let store = store_with(0, (0..1050).map(|n| 5.0 + sine(n)));
        let picture = first(&store, 0, 200, 200, true);
        assert!((picture[0] - 5.0).abs() < 0.07 && picture[2] > picture[0]);
    }

    #[test]
    fn shows_the_latest_stretch_when_there_is_nothing_to_trigger_on() {
        let store = store_with(0, (0..500).map(|_| 0.25));
        assert_eq!(first(&store, 0, 3, 3, true), [0.25; 6]);
        // A ramp that only falls has no rise: the latest samples.
        let store = store_with(0, (0..500).map(|n| -(n as f32)));
        assert_eq!(first(&store, 0, 2, 2, true), [-498.0, -498.0, -499.0, -499.0]);
    }

    #[test]
    fn gives_both_inputs_of_a_scope_over_the_same_stretch() {
        let store = ScopeStore::new();
        // Scope slot 1: its first input counts up, its second down.
        for n in 0..1000 {
            let mut frame = [0.0f32; CHANNELS];
            frame[1] = n as f32;
            frame[SLOTS + 1] = -(n as f32);
            store.write(&frame);
        }
        assert_eq!(store.picture(1, 2, 2, false), vec![vec![998.0, 998.0, 999.0, 999.0], vec![-998.0, -998.0, -999.0, -999.0]]);
        // The other slots' second inputs got silence.
        assert_eq!(store.picture(0, 2, 2, false)[1], [0.0; 4]);
    }

    #[test]
    fn triggers_on_the_second_input_when_the_first_has_nothing_to_trigger_on() {
        let sine = |n: usize| (2.0 * std::f32::consts::PI * n as f32 / 100.0).sin();
        for stop in [1000, 1031, 1066] {
            let store = store_with(SLOTS, (0..stop).map(sine));
            let [flat, wave] = <[Vec<f32>; 2]>::try_from(store.picture(0, 200, 200, true)).unwrap();
            assert_eq!(flat, [0.0; 400]);
            assert!(wave[0].abs() < 0.07 && wave[2] > wave[0], "stopped at {stop}: starts at {} then {}", wave[0], wave[2]);
        }
        // With something on the first, the first decides, and the second is shown from there.
        let store = ScopeStore::new();
        for n in 0..1037 {
            let mut frame = [0.0f32; CHANNELS];
            frame[0] = sine(n);
            frame[SLOTS] = n as f32;
            store.write(&frame);
        }
        let [wave, ramp] = <[Vec<f32>; 2]>::try_from(store.picture(0, 200, 200, true)).unwrap();
        assert!(wave[0].abs() < 0.07 && wave[2] > wave[0]);
        // The last rise with room for 200 samples after it is at sample 800 of the 1037 (or
        // the next, as the sine's rounding falls).
        assert!((800.0..=801.0).contains(&ramp[0]), "the second input from sample {}", ramp[0]);
    }
}
