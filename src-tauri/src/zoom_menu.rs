use tauri::{
    AppHandle, Emitter, Manager, Runtime,
    menu::{Menu, MenuItem, PredefinedMenuItem},
};

const ITEMS: [(&str, &str, &str, &str); 3] = [
    ("zoom-in", "Zoom In", "Увеличить масштаб", "Cmd+Equal"),
    ("zoom-out", "Zoom Out", "Уменьшить масштаб", "Cmd+Minus"),
    (
        "zoom-reset",
        "Actual Size",
        "Сбросить масштаб",
        "Cmd+Digit0",
    ),
];

// Keep Tauri's standard View menu (including Enter Full Screen).
pub fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    for item in menu.items()? {
        if let Some(view) = item.as_submenu()
            && view.text()? == "View"
        {
            for (index, (id, label, _, key)) in ITEMS.into_iter().enumerate() {
                view.insert(&MenuItem::with_id(app, id, label, true, Some(key))?, index)?;
            }
            view.insert(&PredefinedMenuItem::separator(app)?, ITEMS.len())?;
            break;
        }
    }
    Ok(menu)
}

#[tauri::command]
pub fn set_zoom_menu_language<R: Runtime>(app: AppHandle<R>, russian: bool) -> Result<(), String> {
    let menu = app.menu().ok_or("application menu unavailable")?;
    for item in menu.items().map_err(|e| e.to_string())? {
        let Some(view) = item.as_submenu() else {
            continue;
        };
        if view.get(ITEMS[0].0).is_none() {
            continue;
        }
        for (id, en, ru, _) in ITEMS {
            let item = view.get(id).ok_or("missing zoom item")?;
            item.as_menuitem()
                .ok_or("invalid zoom item")?
                .set_text(if russian { ru } else { en })
                .map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    Err("missing zoom menu".into())
}

pub fn menu_event<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if ITEMS.iter().any(|item| item.0 == id)
        && let Some(main) = app.get_webview_window("main")
        && main.is_focused().unwrap_or(false)
    {
        let _ = main.emit("ummka-zoom", id);
    }
}
