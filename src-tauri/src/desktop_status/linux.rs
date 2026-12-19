use super::{Mark, Status, activate, pixels, present};
use gtk::{gio, glib, prelude::*};
use ksni::{Handle, Icon, MenuItem, OfflineReason, ToolTip, Tray, TrayMethods, menu::StandardItem};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

pub(crate) fn shortcuts<R: Runtime>(main: &tauri::WebviewWindow<R>) -> tauri::Result<()> {
    use gtk::{
        gdk::{ModifierType, keys::constants},
        glib::Propagation,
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

pub(super) fn hide(native: gtk::ApplicationWindow) {
    let position = native
        .window()
        .filter(|w| native.is_visible() && w.is::<gdkx11::X11Window>())
        .map(|_| native.position());
    native.hide();
    if let Some((x, y)) = position {
        // GTK resets placement on unmap. Set the position for the next map
        // after hiding so every way of reopening the window uses it.
        native.move_(x, y);
    }
}

pub(super) fn present_from_tray(window: &gtk::ApplicationWindow) {
    if let Some(x11) = window
        .window()
        .and_then(|w| w.downcast::<gdkx11::X11Window>().ok())
    {
        // The panel click arrives over D-Bus. GTK's last input time can
        // predate activity in another app. Refresh it for both map and focus.
        let time = gdkx11::x11_get_server_time(&x11);
        x11.set_user_time(time);
        window.present_with_time(time);
    } else {
        window.present();
    }
}

pub(crate) struct Panel {
    status: watch::Sender<Option<Status>>,
    registration: Mutex<Option<CancellationToken>>,
    lifetime: tokio::sync::Mutex<()>,
    online: AtomicBool,
}

impl Default for Panel {
    fn default() -> Self {
        Self {
            status: watch::channel(None).0,
            registration: Mutex::default(),
            lifetime: tokio::sync::Mutex::default(),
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
                && app.state::<Panel>().available()
                && let Ok(native) = window.gtk_window()
            {
                hide(native);
            } else {
                present(app);
            }
        });
    }
    fn watcher_offline(&self, _: OfflineReason) -> bool {
        // GIO starts a fresh registration when the watcher comes back.
        false
    }
}

impl Panel {
    pub(super) fn available(&self) -> bool {
        // Disabling takes effect before GTK tears down the old registration.
        self.status.borrow().is_some() && self.online.load(Ordering::Acquire)
    }
}

pub(super) fn publish<R: Runtime>(app: &AppHandle<R>, status: Option<Status>) -> bool {
    let panel = app.state::<Panel>();
    panel.status.send_replace(status);
    panel.available()
}

fn availability<R: Runtime>(app: &AppHandle<R>, online: bool) {
    if app.state::<Panel>().online.swap(online, Ordering::AcqRel) == online {
        return;
    }
    let _ = app.emit_to("main", "ummka-status-available", online);
    if !online
        && let Some(main) = app.get_webview_window("main")
        && let Ok(native) = main.gtk_window()
        && !native.is_visible()
    {
        // Losing the host is not a request from the user to take focus.
        native.present();
    }
}

// ksni's watcher_online callback precedes registration and cannot authorize hiding.
fn set_host(app: &AppHandle, present: bool) {
    let panel = app.state::<Panel>();
    let mut registration = panel.registration.lock().unwrap();
    if present {
        if registration.is_none() {
            let stop = CancellationToken::new();
            glib::MainContext::default().spawn_local(register(app.clone(), stop.clone()));
            *registration = Some(stop);
        } else {
            // The first registration may have found a watcher without a host.
            panel.status.send_modify(|_| {});
        }
    } else {
        if let Some(stop) = registration.take() {
            stop.cancel();
        }
        drop(registration);
        availability(app, false);
    }
}

pub(crate) fn watch_panel(app: &AppHandle, bus: &gio::DBusConnection) {
    const WATCHER: &str = "org.kde.StatusNotifierWatcher";
    const HOST: &str = "IsStatusNotifierHostRegistered";
    // A watcher such as Sway can announce a new host without a property change.
    let registered = app.clone();
    let registration = bus.subscribe_to_signal(
        Some(WATCHER),
        Some(WATCHER),
        Some("StatusNotifierHostRegistered"),
        Some("/StatusNotifierWatcher"),
        None,
        gio::DBusSignalFlags::NONE,
        move |_| set_host(&registered, true),
    );
    // Mint keeps the watcher name during a panel restart.
    let changed = app.clone();
    let properties = bus.subscribe_to_signal(
        Some(WATCHER),
        Some("org.freedesktop.DBus.Properties"),
        Some("PropertiesChanged"),
        Some("/StatusNotifierWatcher"),
        Some(WATCHER),
        gio::DBusSignalFlags::NONE,
        move |signal| {
            type Properties = std::collections::HashMap<String, glib::Variant>;
            if let Some((_, values, invalidated)) =
                signal.parameters.get::<(String, Properties, Vec<String>)>()
            {
                if let Some(host) = values.get(HOST).and_then(|v| v.get::<bool>()) {
                    set_host(&changed, host);
                } else if invalidated.iter().any(|name| name == HOST) {
                    set_host(&changed, false);
                    set_host(&changed, true);
                }
            }
        },
    );
    // Dropping either subscription would stop panel updates after startup.
    struct PanelSignals {
        _registration: gio::SignalSubscription,
        _properties: gio::SignalSubscription,
    }
    app.manage(PanelSignals {
        _registration: registration,
        _properties: properties,
    });
    let appeared = app.clone();
    let vanished = app.clone();
    gio::bus_watch_name_on_connection(
        bus,
        WATCHER,
        gio::BusNameWatcherFlags::NONE,
        move |_, _, _| set_host(&appeared, true),
        move |_, _| set_host(&vanished, false),
    );
}

async fn register(app: AppHandle, stop: CancellationToken) {
    let panel = app.state::<Panel>();
    // On a direct owner change ksni can be re-registering the old item.
    // Wait for its connection to close before publishing another service.
    let _lifetime = panel.lifetime.lock().await;
    let mut updates = panel.status.subscribe();
    while !stop.is_cancelled() {
        let desired = updates.borrow_and_update().clone();
        if let Some(status) = desired {
            let tray = Indicator {
                app: app.clone(),
                status,
            };
            // spawn waits for RegisterStatusNotifierItem and the host check.
            match stop.run_until_cancelled(tray.spawn()).await {
                None => return,
                Some(Ok(item)) => {
                    stop.run_until_cancelled(serve(&app, &item, &mut updates))
                        .await;
                    availability(&app, false);
                    item.shutdown().await;
                    continue;
                }
                Some(Err(ksni::Error::Watcher(_) | ksni::Error::WontShow)) => {}
                Some(Err(err)) => eprintln!("Could not register the desktop indicator: {err}"),
            }
        }
        if !matches!(
            stop.run_until_cancelled(updates.changed()).await,
            Some(Ok(()))
        ) {
            return;
        }
    }
}

async fn serve(
    app: &AppHandle,
    item: &Handle<Indicator<tauri::Wry>>,
    updates: &mut watch::Receiver<Option<Status>>,
) {
    if updates.borrow().is_none() {
        return;
    }
    availability(app, true);
    while updates.changed().await.is_ok() {
        let Some(status) = updates.borrow_and_update().clone() else {
            break;
        };
        if item.update(|tray| tray.status = status).await.is_none() {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn disabling_prevents_hiding_before_gtk_removes_the_item() {
        let panel = Panel::default();
        panel.status.send_replace(Some(Status {
            mark: Mark::Read,
            title: String::new(),
            menu: vec![],
        }));
        assert!(!panel.available());
        panel.online.store(true, Ordering::Release);
        assert!(panel.available());
        panel.status.send_replace(None);
        assert!(!panel.available());
    }

    #[test]
    fn panel_uses_argb_at_each_scale() {
        for icon in icons(Mark::Mention) {
            assert_eq!(icon.data.len(), (icon.width * icon.height * 4) as usize);
            assert!(icon.data.chunks_exact(4).any(|p| p == [255, 243, 73, 77]));
        }
    }
}
