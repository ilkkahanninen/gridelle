//! A MIDI keyboard into the preview: its notes go to the patch as the Organelle's keys do
//! (`notes`: pitch velocity, a velocity of 0 ending the note), from whichever MIDI input the
//! Devices pane chose, on any channel. The Organelle has no pitch bend or mod wheel, and the
//! rest of what a keyboard sends is left alone.

use std::collections::BTreeSet;
use std::sync::Mutex;

use midir::{Ignore, MidiInput, MidiInputConnection};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::engine::audio::Messenger;
use crate::engine::pd::Atom;

const CLIENT: &str = "Gridelle";

/// A note from the bytes of a MIDI message: its pitch and velocity, a velocity of 0 for its
/// end (a note-off, or a note-on at 0, as many keyboards send). None for anything else.
pub fn note(message: &[u8]) -> Option<(u8, u8)> {
    match *message {
        [status, pitch, velocity, ..] if status & 0xF0 == 0x90 => Some((pitch & 0x7F, velocity & 0x7F)),
        [status, pitch, _, ..] if status & 0xF0 == 0x80 => Some((pitch & 0x7F, 0)),
        _ => None,
    }
}

/// A note as the editor is told of it, for the Devices pane to show that the keyboard is heard.
#[derive(Clone, Serialize)]
struct Played {
    pitch: u8,
    velocity: u8,
}

/// What the MIDI thread keeps: where notes go, and the keys held, which are let go of in the
/// patch when the keyboard is let go of, so that no note is left sounding.
struct Keys {
    to: Messenger,
    app: AppHandle,
    held: BTreeSet<u8>,
}

impl Keys {
    fn play(&mut self, pitch: u8, velocity: u8) {
        if velocity > 0 {
            self.held.insert(pitch);
        } else {
            self.held.remove(&pitch);
        }
        let _ = self.to.send("notes", vec![Atom::Float(pitch as f32), Atom::Float(velocity as f32)]);
        let _ = self.app.emit("midi-note", Played { pitch, velocity });
    }
}

fn client() -> Result<MidiInput, String> {
    MidiInput::new(CLIENT).map_err(|e| format!("MIDI is not available ({e})."))
}

/// The MIDI input the preview listens to, if any.
#[derive(Default)]
pub struct Midi {
    connection: Mutex<Option<MidiInputConnection<Keys>>>,
}

impl Midi {
    /// The MIDI inputs there are, by name.
    pub fn inputs() -> Result<Vec<String>, String> {
        let input = client()?;
        Ok(input.ports().iter().filter_map(|port| input.port_name(port).ok()).collect())
    }

    /// Listen to the MIDI input by `name`, or to none. The keys still held on the one listened
    /// to before are let go of in the patch first.
    pub fn connect(&self, name: Option<&str>, to: &Messenger, app: &AppHandle) -> Result<(), String> {
        let mut connection = self.connection.lock().unwrap();
        if let Some(old) = connection.take() {
            let (_, mut keys) = old.close();
            for pitch in std::mem::take(&mut keys.held) {
                keys.play(pitch, 0);
            }
        }
        let Some(name) = name else { return Ok(()) };
        let mut input = client()?;
        // System exclusive, clock and active sensing: nothing a note needs.
        input.ignore(Ignore::All);
        let port = input
            .ports()
            .into_iter()
            .find(|port| input.port_name(port).is_ok_and(|n| n == name))
            .ok_or_else(|| format!("{name} is not connected."))?;
        let keys = Keys { to: to.clone(), app: app.clone(), held: BTreeSet::new() };
        let opened = input
            .connect(
                &port,
                "gridelle-keyboard",
                |_, message, keys: &mut Keys| {
                    if let Some((pitch, velocity)) = note(message) {
                        keys.play(pitch, velocity);
                    }
                },
                keys,
            )
            .map_err(|e| format!("{name} could not be opened ({e})."))?;
        *connection = Some(opened);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::note;

    #[test]
    fn reads_notes_on_any_channel_and_nothing_else() {
        assert_eq!(note(&[0x90, 60, 100]), Some((60, 100)));
        assert_eq!(note(&[0x9F, 72, 1]), Some((72, 1)), "channel 16");
        assert_eq!(note(&[0x90, 60, 0]), Some((60, 0)), "a note-on at 0 ends the note");
        assert_eq!(note(&[0x83, 64, 40]), Some((64, 0)), "a note-off ends it, whatever its velocity");
        assert_eq!(note(&[0xB0, 1, 64]), None, "a controller");
        assert_eq!(note(&[0xE0, 0, 64]), None, "pitch bend");
        assert_eq!(note(&[0x90, 60]), None, "cut short");
        assert_eq!(note(&[]), None);
    }
}
