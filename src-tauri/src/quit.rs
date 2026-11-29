//! Holding the way out while the patch has unsaved changes.
//!
//! The front end says whether quitting now would lose something (`set_unsaved`). While it
//! would, closing the window and quitting the app are held, and the front end is asked
//! (`quit-requested`); it answers by saving, by doing nothing, or with the `quit` command.
//! When nothing would be lost, nothing is held, so a front end that stopped answering can
//! still be quit.
//!
//! There are two ways out. Closing the window (its button, ⌘W) is a `CloseRequested` event,
//! and since the app has one window, it quits too. Quitting (⌘Q, the menu, the Dock, logging
//! out) is `-[NSApplication terminate:]` on macOS, which ends the process at once: tao sends
//! no event for it and its app delegate has no `applicationShouldTerminate:`, so one is added.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use tauri::{AppHandle, Emitter, Window, WindowEvent};

/// The event that asks the front end whether to quit.
const QUIT_REQUESTED: &str = "quit-requested";

/// Whether quitting would lose changes, as the front end last said.
static UNSAVED: AtomicBool = AtomicBool::new(false);
/// Set once the user has agreed to quit, so that nothing holds the way out after that.
static QUITTING: AtomicBool = AtomicBool::new(false);
static APP: OnceLock<AppHandle> = OnceLock::new();

fn holds() -> bool {
    UNSAVED.load(Ordering::SeqCst) && !QUITTING.load(Ordering::SeqCst)
}

fn ask() {
    if let Some(app) = APP.get() {
        let _ = app.emit(QUIT_REQUESTED, ());
    }
}

/// Start holding: call once, from `setup`, when the app delegate is in place.
pub fn install(app: &AppHandle) {
    let _ = APP.set(app.clone());
    #[cfg(target_os = "macos")]
    macos::hold_terminate();
}

/// For `Builder::on_window_event`.
pub fn on_window_event(_window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if holds() {
            api.prevent_close();
            ask();
        }
    }
}

#[tauri::command]
pub fn set_unsaved(unsaved: bool) {
    UNSAVED.store(unsaved, Ordering::SeqCst);
}

/// Quit, whatever is unsaved: the user has been asked.
#[tauri::command]
pub fn quit(app: AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    // tao ends its loop with `stop:`, not `terminate:`, so this does not come back here.
    app.exit(0);
}

#[cfg(target_os = "macos")]
mod macos {
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{class, msg_send, sel};

    /// `NSTerminateCancel` and `NSTerminateNow`, of `NSApplicationTerminateReply`.
    const CANCEL: usize = 0;
    const NOW: usize = 1;

    pub fn hold_terminate() {
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let delegate: *mut AnyObject = msg_send![app, delegate];
            let Some(delegate) = delegate.as_ref() else {
                eprintln!("quit guard: the app has no delegate, so quitting is not held");
                return;
            };
            let class = delegate.class() as *const AnyClass as *mut AnyClass;
            let imp: Imp = std::mem::transmute(
                should_terminate as extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> usize,
            );
            // Returns an `NSUInteger` ("Q"); takes self, the selector and the sender.
            let added = objc2::ffi::class_addMethod(class, sel!(applicationShouldTerminate:), imp, c"Q@:@".as_ptr());
            if !added.as_bool() {
                eprintln!("quit guard: the app delegate answers applicationShouldTerminate: already, so quitting is not held");
            }
        }
    }

    /// Cancelling during a logout makes macOS say that Gridelle stopped it, which is the point.
    extern "C-unwind" fn should_terminate(_this: &AnyObject, _cmd: Sel, _sender: *mut AnyObject) -> usize {
        if super::holds() {
            super::ask();
            CANCEL
        } else {
            NOW
        }
    }
}
