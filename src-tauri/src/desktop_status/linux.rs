use super::{Mark, Status, activate, pixels, present};
use ksni::{Handle, Icon, MenuItem, OfflineReason, ToolTip, Tray, TrayMethods, menu::StandardItem};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::sync::Mutex;

pub(crate) fn shortcuts<R: Runtime>(main: &tauri::WebviewWindow<R>) -> tauri::Result<()> {
    use gtk::{
        gdk::{ModifierType, keys::constants},
        glib::Propagation,
        prelude::*,
    };
    let app = main.app_handle().clone();
    main.gtk_window()?.connect_key_press_event(move |_, event| {
        if event.state() & gtk::accelerator_get_default_mod_mask() != ModifierType::CONTROL_MASK {
            return Propagation::Proceed;
        }
        match event.keyval().to_lower() {
            constants::q => app.exit(0),
            constants::w => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
            }
            _ => return Propagation::Proceed,
        }
        Propagation::Stop
    });
    Ok(())
}

pub(crate) struct Panel<R: Runtime> {
    handle: Mutex<Option<Handle<Indicator<R>>>>,
    pub(super) online: AtomicBool,
}

impl<R: Runtime> Default for Panel<R> {
    fn default() -> Self {
        Self {
            handle: Mutex::new(None),
            online: AtomicBool::new(false),
        }
    }
}

struct Indicator<R: Runtime> {
    app: AppHandle<R>,
    status: Status,
}

fn icons(mark: Mark) -> Vec<Icon> {
    const SOURCES: &[&[u8]] = &[
        include_bytes!("../../icons/symbols/png/ummka-16.png"),
        include_bytes!("../../icons/symbols/png/ummka-20.png"),
        include_bytes!("../../icons/symbols/png/ummka-22.png"),
        include_bytes!("../../icons/symbols/png/ummka-24.png"),
        include_bytes!("../../icons/symbols/png/ummka-32.png"),
        include_bytes!("../../icons/symbols/png/ummka-44.png"),
        include_bytes!("../../icons/symbols/png/ummka-48.png"),
    ];
    SOURCES
        .iter()
        .map(|source| {
            let (size, mut data) = pixels(source, mark);
            for pixel in data.chunks_exact_mut(4) {
                pixel.rotate_right(1);
            }
            Icon {
                width: size as i32,
                height: size as i32,
                data,
            }
        })
        .collect()
}

impl<R: Runtime> Indicator<R> {
    // GTK windows belong to the main loop, not the D-Bus service task.
    fn dispatch(&self, run: impl FnOnce(&AppHandle<R>) + Send + 'static) {
        let app = self.app.clone();
        let _ = self.app.run_on_main_thread(move || run(&app));
    }

    fn availability(&self, online: bool) {
        self.app
            .state::<Panel<R>>()
            .online
            .store(online, Ordering::Release);
        self.dispatch(move |app| {
            let _ = app.emit_to("main", "ummka-status-available", online);
            if !online
                && let Some(main) = app.get_webview_window("main")
                && matches!(main.is_visible(), Ok(false))
            {
                present(app);
            }
        });
    }
}

impl<R: Runtime> Tray for Indicator<R> {
    fn id(&self) -> String {
        self.app.config().identifier.clone()
    }
    fn title(&self) -> String {
        self.status.title.clone()
    }
    fn tool_tip(&self) -> ToolTip {
        ToolTip {
            title: self.title(),
            ..Default::default()
        }
    }
    fn icon_pixmap(&self) -> Vec<Icon> {
        icons(self.status.mark)
    }
    fn menu(&self) -> Vec<MenuItem<Self>> {
        self.status
            .menu
            .iter()
            .map(|item| {
                let Some(item) = item else {
                    return MenuItem::Separator;
                };
                let action = item.action.clone();
                StandardItem {
                    label: item.label.replace('_', "__"),
                    activate: Box::new(move |tray: &mut Self| {
                        let action = action.clone();
                        tray.dispatch(move |app| activate(app, &action));
                    }),
                    ..Default::default()
                }
                .into()
            })
            .collect()
    }
    fn activate(&mut self, _: i32, _: i32) {
        self.dispatch(|app| {
            if let Some(window) = app.get_webview_window("main")
                && window.is_focused().unwrap_or(false)
                && window.is_visible().unwrap_or(false)
                && !window.is_minimized().unwrap_or(true)
                && app.state::<Panel<R>>().online.load(Ordering::Acquire)
            {
                let _ = window.hide();
            } else {
                present(app);
            }
        });
    }
    fn watcher_online(&self) {
        self.availability(true);
    }
    fn watcher_offline(&self, _: OfflineReason) -> bool {
        self.availability(false);
        true
    }
}

pub(super) async fn publish<R: Runtime>(
    app: AppHandle<R>,
    status: Option<Status>,
) -> Result<bool, String> {
    let panel = app.state::<Panel<R>>();
    let mut current = panel.handle.lock().await;
    if let Some(status) = status {
        if let Some(handle) = current.as_ref() {
            if handle
                .update(|indicator| indicator.status = status)
                .await
                .is_none()
            {
                panel.online.store(false, Ordering::Release);
                *current = None;
                return Err("The desktop indicator stopped".into());
            }
        } else {
            let tray = Indicator {
                app: app.clone(),
                status,
            };
            match tray.spawn().await {
                Ok(handle) => {
                    *current = Some(handle);
                    panel.online.store(true, Ordering::Release);
                }
                Err(ksni::Error::Watcher(_) | ksni::Error::WontShow) => return Ok(false),
                Err(error) => return Err(error.to_string()),
            }
        }
    } else {
        panel.online.store(false, Ordering::Release);
        if let Some(handle) = current.take() {
            handle.shutdown().await;
        }
    }
    Ok(panel.online.load(Ordering::Acquire))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn panel_uses_argb_at_each_scale() {
        for icon in icons(Mark::Mention) {
            assert_eq!(icon.data.len(), (icon.width * icon.height * 4) as usize);
            assert!(icon.data.chunks_exact(4).any(|p| p == [255, 243, 73, 77]));
        }
    }
}
