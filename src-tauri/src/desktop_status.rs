use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager, Runtime};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub(crate) use linux::{Panel, shortcuts, watch_panel};
#[cfg(target_os = "macos")]
pub(crate) mod macos;

#[derive(Clone, Copy, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Mark {
    Read,
    Unread,
    Mention,
}

#[derive(Clone, Deserialize)]
struct Item {
    label: String,
    action: String,
}

#[derive(Clone, Deserialize)]
pub(crate) struct Status {
    mark: Mark,
    title: String,
    menu: Vec<Option<Item>>,
}

#[derive(Default)]
pub(crate) struct ClosePolicy {
    background: AtomicBool,
    #[cfg(target_os = "macos")]
    hide_after_fullscreen: AtomicBool,
}

pub(crate) fn hide_on_close<R: Runtime>(window: &tauri::Window<R>) -> bool {
    let policy = window.state::<ClosePolicy>();
    if !policy.background.load(Ordering::Acquire) {
        return false;
    }
    #[cfg(target_os = "macos")]
    if window.is_fullscreen().unwrap_or(false) {
        if policy.hide_after_fullscreen.swap(true, Ordering::AcqRel) {
            return true;
        }
        if window.set_fullscreen(false).is_ok() {
            return true;
        }
        policy.hide_after_fullscreen.store(false, Ordering::Release);
        return false;
    }
    #[cfg(target_os = "linux")]
    {
        window.state::<Panel>().available() && window.gtk_window().map(linux::hide).is_ok()
    }
    #[cfg(target_os = "macos")]
    window.hide().is_ok()
}

#[cfg(target_os = "macos")]
pub(crate) fn exited_fullscreen<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    if window
        .state::<ClosePolicy>()
        .hide_after_fullscreen
        .swap(false, Ordering::AcqRel)
    {
        let _ = window.hide();
    }
}

#[tauri::command]
pub(crate) async fn sync_desktop_status<R: Runtime>(
    app: AppHandle<R>,
    status: Option<Status>,
    background: bool,
) -> Result<bool, String> {
    if app.config().plugins.0.contains_key("ummkaFixture") {
        return Ok(false);
    }
    app.state::<ClosePolicy>()
        .background
        .store(background, Ordering::Release);
    #[cfg(target_os = "linux")]
    return Ok(linux::publish(&app, status));
    #[cfg(target_os = "macos")]
    macos::publish(&app, status).map_err(|error| error.to_string())
}

pub(crate) fn present<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "linux")]
        if let Ok(native) = window.gtk_window() {
            linux::present_from_tray(&native);
        }
        #[cfg(target_os = "macos")]
        {
            app.state::<ClosePolicy>()
                .hide_after_fullscreen
                .store(false, Ordering::Release);
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
}

fn activate<R: Runtime>(app: &AppHandle<R>, action: &str) {
    if action == "quit" {
        app.exit(0);
        return;
    }
    present(app);
    if action != "open" {
        let _ = app.emit_to("main", "ummka-status-action", action);
    }
}

// Use the existing small bear at each native size. The transparent gap around
// the mark keeps it distinct when AppKit tints the whole mask a single color.
fn pixels(source: &[u8], mark: Mark) -> (u32, Vec<u8>) {
    let mut reader = png::Decoder::new(std::io::Cursor::new(source))
        .read_info()
        .unwrap();
    let mut rgba = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut rgba).unwrap();
    let size = info.width;
    assert_eq!(size, info.height);
    assert_eq!(info.color_type, png::ColorType::Rgba);
    let extent = size as f32;
    let (radius, rgb) = match mark {
        Mark::Read => return (size, rgba),
        Mark::Mention => (extent * 0.175, [243, 73, 77]),
        Mark::Unread => (extent * 0.11, [64, 158, 255]),
    };
    let center = extent - radius;
    for (i, pixel) in rgba.chunks_exact_mut(4).enumerate() {
        let x = (i as u32 % size) as f32 + 0.5;
        let y = (i as u32 / size) as f32 + 0.5;
        let edge = (x - center).hypot(y - center) - radius;
        if edge < 0.5 {
            pixel[..3].copy_from_slice(&rgb);
            pixel[3] = ((0.5 - edge).min(1.0) * 255.0) as u8;
        } else if edge < extent * 0.067 + 0.5 {
            pixel[3] = 0;
        }
    }
    (size, rgba)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mention_has_a_larger_mark_even_without_color() {
        let source = include_bytes!("../icons/symbols/png/ummka-menu-36.png");
        let (size, original) = pixels(source, Mark::Read);
        assert_eq!(size, 36);
        let changes = |mark| {
            pixels(source, mark)
                .1
                .chunks_exact(4)
                .zip(original.chunks_exact(4))
                .filter(|(a, b)| a[3] > b[3])
                .count()
        };
        assert!(changes(Mark::Unread) > 0);
        assert!(changes(Mark::Mention) > changes(Mark::Unread));
    }
}
