use super::{Status, activate, pixels};
use tauri::{
    AppHandle, Runtime,
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
};

const ID: &str = "ummka-status";
const PREFIX: &str = "ummka-status:";

pub(crate) fn menu_event<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if let Some(action) = id.strip_prefix(PREFIX) {
        activate(app, action);
    }
}

pub(super) fn publish<R: Runtime>(
    app: &AppHandle<R>,
    status: Option<Status>,
) -> tauri::Result<bool> {
    let Some(status) = status else {
        app.remove_tray_by_id(ID);
        return Ok(false);
    };
    let menu = Menu::new(app)?;
    for item in status.menu {
        if let Some(item) = item {
            menu.append(&MenuItem::with_id(
                app,
                format!("{PREFIX}{}", item.action),
                item.label,
                true,
                None::<&str>,
            )?)?;
        } else {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
    }
    let (size, data) = pixels(
        include_bytes!("../../icons/symbols/png/ummka-symbolic-36.png"),
        status.mark,
    );
    let icon = Image::new_owned(data, size, size);
    if let Some(tray) = app.tray_by_id(ID) {
        tray.set_icon_with_as_template(Some(icon), true)?;
        tray.set_tooltip(Some(status.title))?;
        tray.set_menu(Some(menu))?;
    } else {
        TrayIconBuilder::with_id(ID)
            .icon(icon)
            .icon_as_template(true)
            .tooltip(status.title)
            .menu(&menu)
            .build(app)?;
    }
    Ok(true)
}
