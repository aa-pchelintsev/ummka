use super::{Mark, Status, activate, pixels, present};
use gtk::{gio, glib};
use ksni::{Handle, Icon, MenuItem, OfflineReason, ToolTip, Tray, TrayMethods, menu::StandardItem};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::sync::watch;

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

pub(crate) struct Panel {
    status: watch::Sender<Option<Status>>,
    registration: Mutex<Option<glib::JoinHandle<()>>>,
    pub(super) online: AtomicBool,
}

impl Default for Panel {
    fn default() -> Self {
        Self {
            status: watch::channel(None).0,
            registration: Mutex::default(),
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
                && app.state::<Panel>().online.load(Ordering::Acquire)
            {
                let _ = window.hide();
            } else {
                present(app);
            }
        });
    }
    fn watcher_offline(&self, _: OfflineReason) -> bool {
        // GIO owns the watcher lifetime. Never let ksni re-register this item.
        false
    }
}

pub(super) fn publish<R: Runtime>(app: &AppHandle<R>, status: Option<Status>) -> bool {
    let panel = app.state::<Panel>();
    let enabled = status.is_some();
    panel.status.send_replace(status);
    enabled && panel.online.load(Ordering::Acquire)
}

fn availability<R: Runtime>(app: &AppHandle<R>, online: bool) {
    if app.state::<Panel>().online.swap(online, Ordering::AcqRel) == online {
        return;
    }
    let _ = app.emit_to("main", "ummka-status-available", online);
    if !online
        && let Some(main) = app.get_webview_window("main")
        && matches!(main.is_visible(), Ok(false))
    {
        present(app);
    }
}

// One registration task per watcher lifetime on the GTK context. ksni's
// watcher_online callback precedes registration and cannot authorize hiding.
pub(crate) fn watch_panel(app: &AppHandle, bus: &gio::DBusConnection) {
    let appeared = app.clone();
    let vanished = app.clone();
    gio::bus_watch_name_on_connection(
        bus,
        "org.kde.StatusNotifierWatcher",
        gio::BusNameWatcherFlags::NONE,
        move |_, _, _| {
            let panel = appeared.state::<Panel>();
            let task = glib::MainContext::default()
                .spawn_local(register(appeared.clone(), panel.status.subscribe()));
            *panel.registration.lock().unwrap() = Some(task);
        },
        move |_, _| {
            if let Some(task) = vanished
                .state::<Panel>()
                .registration
                .lock()
                .unwrap()
                .take()
            {
                task.abort();
            }
            availability(&vanished, false);
        },
    );
}

struct Registered(Handle<Indicator<tauri::Wry>>);
impl Drop for Registered {
    fn drop(&mut self) {
        // shutdown enqueues the request immediately, including on owner loss.
        drop(self.0.shutdown());
    }
}

async fn register(app: AppHandle, mut updates: watch::Receiver<Option<Status>>) {
    let mut current: Option<Registered> = None;
    loop {
        let desired = updates.borrow_and_update().clone();
        match (desired, current.as_ref()) {
            (None, _) => current = None,
            (Some(status), Some(item)) => {
                if item.0.update(|tray| tray.status = status).await.is_none() {
                    current = None;
                }
            }
            (Some(status), None) => {
                let tray = Indicator {
                    app: app.clone(),
                    status,
                };
                // spawn waits for RegisterStatusNotifierItem and the host check.
                match tray.spawn().await {
                    Ok(handle) => current = Some(Registered(handle)),
                    Err(ksni::Error::Watcher(_) | ksni::Error::WontShow) => {}
                    Err(err) => eprintln!("Could not register the desktop indicator: {err}"),
                }
            }
        }
        availability(&app, current.is_some() && updates.borrow().is_some());
        if updates.changed().await.is_err() {
            break;
        }
    }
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
