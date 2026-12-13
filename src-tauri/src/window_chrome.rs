use block2::RcBlock;
use objc2::{
    MainThreadMarker, class,
    rc::Retained,
    runtime::{AnyObject, NSObjectProtocol, ProtocolObject},
};
use objc2_app_kit::{
    NSApplication, NSResponder, NSView, NSWindow, NSWindowButton,
    NSWindowDidChangeOcclusionStateNotification, NSWindowDidEnterFullScreenNotification,
    NSWindowDidExitFullScreenNotification, NSWindowDidMoveNotification, NSWindowOcclusionState,
    NSWindowStyleMask, NSWindowWillCloseNotification, NSWindowWillEnterFullScreenNotification,
    NSWindowWillExitFullScreenNotification,
};
use objc2_foundation::{NSIntersectsRect, NSNotification, NSNotificationCenter, NSOperationQueue};
use serde::Serialize;
use std::{cell::RefCell, ptr::NonNull, sync::Mutex};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, State};

const CHANGE: &str = "desktop-window-chrome-changed";

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Chrome {
    #[default]
    Windowed,
    Fullscreen,
    FullscreenControls,
}

#[derive(Clone, Copy, Default, Serialize)]
pub(crate) struct ChromeSnapshot {
    mode: Chrome,
    revision: u64,
}

#[derive(Default)]
pub(crate) struct WindowChrome(Mutex<ChromeSnapshot>);

#[tauri::command]
pub(crate) fn read_desktop_window_chrome(chrome: State<'_, WindowChrome>) -> ChromeSnapshot {
    *chrome.0.lock().unwrap()
}

fn publish<R: Runtime>(app: &AppHandle<R>, next: Chrome) {
    let snapshot = {
        let chrome = app.state::<WindowChrome>();
        let mut current = chrome.0.lock().unwrap();
        if current.mode == next {
            return;
        }
        current.mode = next;
        current.revision += 1;
        *current
    };
    let _ = app.emit_to(EventTarget::webview("main"), CHANGE, snapshot);
}

type Observer = Retained<ProtocolObject<dyn NSObjectProtocol>>;
thread_local! {
    static OBSERVERS: RefCell<Vec<Observer>> = const { RefCell::new(Vec::new()) };
    static FULLSCREEN_RESPONDER: RefCell<Option<Retained<NSView>>> = const { RefCell::new(None) };
}

fn remove_observers() {
    FULLSCREEN_RESPONDER.with(|responder| responder.take());
    let center = NSNotificationCenter::defaultCenter();
    let observers = OBSERVERS.with(|observers| observers.take());
    for observer in observers {
        // Each token came from this notification center on the main thread.
        unsafe { center.removeObserver(ProtocolObject::as_ref(&*observer)) };
    }
}

#[derive(Clone, Copy)]
enum Change {
    WillEnter,
    Entered,
    WillExit,
    Exited,
    ButtonWindowChanged,
    Closed,
}

fn webkit_responder(window: &NSWindow) -> Option<Retained<NSView>> {
    let responder = window.firstResponder()?.downcast::<NSView>().ok()?;
    let mut parent = Some(responder.clone());
    while let Some(view) = parent {
        if view.isKindOfClass(class!(WKWebView)) {
            return Some(responder);
        }
        // The views are retained and traversal stays on the AppKit thread.
        parent = unsafe { view.superview() };
    }
    None
}

fn restore_webkit_responder(window: &NSWindow, main: MainThreadMarker) {
    let Some(saved) = FULLSCREEN_RESPONDER.with(|responder| responder.take()) else {
        return;
    };
    let owner = saved.window();
    if !NSApplication::sharedApplication(main).isActive()
        || !window.isKeyWindow()
        || !owner
            .as_deref()
            .is_some_and(|owner| std::ptr::eq(owner, window))
    {
        return;
    }
    let Some(current) = window.firstResponder() else {
        return;
    };
    let native: &NSResponder = window;
    let reset_by_tao = std::ptr::eq(&*current, native)
        || window.contentView().is_some_and(|content| {
            let root: &NSResponder = &content;
            std::ptr::eq(&*current, root)
        });
    if reset_by_tao {
        window.makeFirstResponder(Some(&saved));
    }
}

fn controls_overlap(window: &NSWindow) -> bool {
    let Some(content) = window.contentView() else {
        return false;
    };
    let Some(button) = window.standardWindowButton(NSWindowButton::CloseButton) else {
        return false;
    };
    let Some(owner) = button.window() else {
        return false;
    };
    // AppKit sometimes leaves the button window ordered in with an unchanged
    // frame while the fullscreen menu hides. Occlusion records that transition.
    if !owner.isVisible()
        || !owner
            .occlusionState()
            .contains(NSWindowOcclusionState::Visible)
        || button.isHiddenOrHasHiddenAncestor()
    {
        return false;
    }
    let content = window.convertRectToScreen(content.convertRect_toView(content.bounds(), None));
    let button = owner.convertRectToScreen(button.convertRect_toView(button.bounds(), None));
    NSIntersectsRect(content, button)
}

fn fullscreen_chrome(window: &NSWindow) -> Chrome {
    if controls_overlap(window) {
        Chrome::FullscreenControls
    } else {
        Chrome::Fullscreen
    }
}

pub(crate) fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("main") else {
        return Err(tauri::Error::WindowNotFound);
    };
    let _main = MainThreadMarker::new().expect("observe the window on the AppKit thread");
    // Tauri owns this NSWindow, and only the main thread dereferences the pointer.
    let native = unsafe { &*window.ns_window()?.cast::<NSWindow>() };
    if native.styleMask().contains(NSWindowStyleMask::FullScreen) {
        publish(app, fullscreen_chrome(native));
    }

    let center = NSNotificationCenter::defaultCenter();
    let queue = NSOperationQueue::mainQueue();
    let target: &AnyObject = native;
    // The global observers also receive events from the system window that
    // hosts the fullscreen buttons.
    let sources = unsafe {
        [
            (
                NSWindowWillEnterFullScreenNotification,
                Some(target),
                Change::WillEnter,
            ),
            (
                NSWindowDidEnterFullScreenNotification,
                Some(target),
                Change::Entered,
            ),
            (
                NSWindowWillExitFullScreenNotification,
                Some(target),
                Change::WillExit,
            ),
            (
                NSWindowDidExitFullScreenNotification,
                Some(target),
                Change::Exited,
            ),
            (
                NSWindowDidMoveNotification,
                None,
                Change::ButtonWindowChanged,
            ),
            (
                NSWindowDidChangeOcclusionStateNotification,
                None,
                Change::ButtonWindowChanged,
            ),
            (NSWindowWillCloseNotification, Some(target), Change::Closed),
        ]
    };
    let observers = sources
        .into_iter()
        .map(|(name, object, change)| {
            let app = app.clone();
            let window = window.clone();
            let callback = RcBlock::new(move |event: NonNull<NSNotification>| {
                if MainThreadMarker::new().is_none() {
                    return;
                };
                if matches!(change, Change::Closed) {
                    return remove_observers();
                }
                let buttons_changed = matches!(change, Change::ButtonWindowChanged);
                if buttons_changed
                    && app.state::<WindowChrome>().0.lock().unwrap().mode == Chrome::Windowed
                {
                    return;
                }
                let Ok(pointer) = window.ns_window() else {
                    return;
                };
                // This callback runs on the main queue while Tauri owns the window.
                let native = unsafe { &*pointer.cast::<NSWindow>() };
                match change {
                    Change::WillEnter => {
                        return crate::window_state::save_before_fullscreen(&app, native);
                    }
                    Change::WillExit => {
                        crate::window_state::begin_fullscreen_exit(&app);
                        let focus = native
                            .isKeyWindow()
                            .then(|| webkit_responder(native))
                            .flatten();
                        FULLSCREEN_RESPONDER.with(|responder| responder.replace(focus));
                        return;
                    }
                    Change::Exited => {
                        // Tao restores the native style and can replace WebKit's responder
                        // in this same notification. Run after the delegate returns.
                        let window = window.clone();
                        let restore = RcBlock::new(move || {
                            let Some(main) = MainThreadMarker::new() else {
                                return;
                            };
                            if let Ok(pointer) = window.ns_window() {
                                let native = unsafe { &*pointer.cast::<NSWindow>() };
                                crate::window_state::finish_fullscreen_exit(native);
                                restore_webkit_responder(native, main);
                                crate::desktop_status::exited_fullscreen(&window);
                            }
                        });
                        unsafe { NSOperationQueue::mainQueue().addOperationWithBlock(&restore) };
                        return publish(&app, Chrome::Windowed);
                    }
                    Change::Entered => crate::window_state::record_fullscreen_entry(&app),
                    _ => {}
                }

                if buttons_changed {
                    let owner = native
                        .standardWindowButton(NSWindowButton::CloseButton)
                        .and_then(|button| button.window());
                    // The center keeps the event alive during its callback.
                    let object = unsafe { event.as_ref() }.object();
                    if !owner
                        .as_deref()
                        .zip(object.as_deref())
                        .is_some_and(|(owner, object)| {
                            let owner: &AnyObject = owner;
                            std::ptr::eq(owner, object)
                        })
                    {
                        return;
                    }
                }
                publish(&app, fullscreen_chrome(native));
            });
            // The block captures only Tauri handles and a Copy change kind. AppKit
            // access and token removal are addressed to the main operation queue.
            unsafe {
                center.addObserverForName_object_queue_usingBlock(
                    Some(name),
                    object,
                    Some(&queue),
                    &callback,
                )
            }
        })
        .collect();
    OBSERVERS.with(|active| active.replace(observers));
    crate::window_state::restore(&window, native)
}
