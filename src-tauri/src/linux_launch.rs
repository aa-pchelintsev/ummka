use crate::linux_profile::LinuxProfile;
use glib::translate::{ToGlibPtr, from_glib_full};
use gtk::prelude::*;
use gtk::{gio, glib};
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;
use tauri::{App, Manager};

enum WindowState {
    Starting(Option<String>),
    Ready(gtk::ApplicationWindow),
}

impl WindowState {
    fn present(&mut self, token: String) {
        match self {
            Self::Starting(pending) => *pending = Some(token),
            Self::Ready(window) => {
                present(window, &token);
            }
        }
    }
}

pub(crate) fn present(window: &gtk::ApplicationWindow, token: &str) {
    if !token.is_empty() {
        window.set_startup_id(token);
    }
    window.present();
}

fn open_link(app: &tauri::AppHandle, state: &RefCell<WindowState>, token: &str, href: &str) {
    if let Ok(url) = tauri::Url::parse(href)
        && url.scheme() == "ummka"
    {
        crate::channels_links::deliver(app, [url], None, || {
            state.borrow_mut().present(token.to_owned())
        });
    }
}

pub(crate) struct ProfileWindow {
    registration: gio::Application,
    state: Rc<RefCell<WindowState>>,
}

impl ProfileWindow {
    pub fn register(app: &App, token: &str) -> Result<Option<Self>, Box<dyn std::error::Error>> {
        let profile = LinuxProfile::open(&app.config().identifier)?;
        let name = format!("io.github.muxx.ummka.Profile.p{}", profile.key);
        // The desktop file uses %u for one external URL. Other process arguments
        // are not links and never reach the native inbox.
        let mut args = std::env::args_os().skip(1);
        let link = args
            .next()
            .and_then(|arg| arg.into_string().ok())
            .filter(|href| {
                args.next().is_none()
                    && href
                        .get(..6)
                        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("ummka:"))
            });
        // The bus releases the name when its owner exits, including during registration
        // or activation. A new election can then claim the name or reach its successor.
        loop {
            match Self::claim_or_present(app.handle(), &name, token, link.as_deref()) {
                Err(error) if owner_disappeared(&error) => continue,
                result => return Ok(result?),
            }
        }
    }

    fn claim_or_present(
        app: &tauri::AppHandle,
        name: &str,
        token: &str,
        link: Option<&str>,
    ) -> Result<Option<Self>, glib::Error> {
        let registration = gio::Application::new(Some(name), gio::ApplicationFlags::empty());
        let present = gio::SimpleAction::new("present", Some(gtk::glib::VariantTy::STRING));
        let state = Rc::new(RefCell::new(WindowState::Starting(None)));
        let target = Rc::clone(&state);
        present.connect_activate(move |_, value| {
            if let Some(token) = value.and_then(|v| v.str()) {
                target.borrow_mut().present(token.to_owned());
            }
        });
        registration.add_action(&present);
        let open = gio::SimpleAction::new(
            "open-link",
            Some(&<(String, String)>::static_variant_type()),
        );
        let target = Rc::clone(&state);
        let handle = app.clone();
        open.connect_activate(move |_, value| {
            if let Some((token, href)) = value.and_then(|v| v.get::<(String, String)>()) {
                open_link(&handle, &target, &token, &href);
            }
        });
        registration.add_action(&open);
        registration.register(gio::Cancellable::NONE)?;
        if registration.is_remote() {
            let bus = registration
                .dbus_connection()
                .expect("remote application bus");
            let path = registration
                .dbus_object_path()
                .expect("registered application path");
            let platform = BTreeMap::<String, glib::Variant>::new();
            let (action, parameter) = match link {
                Some(href) => ("open-link", (token, href).to_variant()),
                None => ("present", token.to_variant()),
            };
            // The desktop application protocol replies after invoking the action.
            bus.call_sync(
                Some(name),
                &path,
                "org.freedesktop.Application",
                "ActivateAction",
                Some(&(action, vec![parameter], platform).to_variant()),
                Some(glib::VariantTy::UNIT),
                gio::DBusCallFlags::NO_AUTO_START,
                -1,
                gio::Cancellable::NONE,
            )?;
            return Ok(None);
        }
        if let Some(href) = link {
            open_link(app, &state, token, href);
        }
        Ok(Some(Self {
            registration,
            state,
        }))
    }

    pub fn ready(&self, app: &tauri::AppHandle) {
        let window = app.get_webview_window("main").expect("missing main window");
        let window = window.gtk_window().expect("missing GTK window");
        if let Some(bus) = self.registration.dbus_connection() {
            crate::desktop_status::watch_panel(app, &bus);
            crate::rest_ipc::linux_notifications::install(app, bus);
        }
        let mut state = self.state.borrow_mut();
        if let WindowState::Starting(Some(token)) =
            std::mem::replace(&mut *state, WindowState::Ready(window))
        {
            state.present(token);
        }
    }
}

fn owner_disappeared(error: &glib::Error) -> bool {
    let name = remote_error_name(error);
    matches!(
        name.as_deref(),
        Some(
            "org.freedesktop.DBus.Error.NameHasNoOwner"
                | "org.freedesktop.DBus.Error.ServiceUnknown"
                | "org.freedesktop.DBus.Error.NoReply"
        )
    )
}

pub(crate) fn remote_error_name(error: &glib::Error) -> Option<glib::GString> {
    // gio 0.18 exposes the D-Bus error name through its C binding.
    unsafe {
        from_glib_full(gio::ffi::g_dbus_error_get_remote_error(
            error.to_glib_none().0,
        ))
    }
}
