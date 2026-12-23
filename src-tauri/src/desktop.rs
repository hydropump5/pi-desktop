use std::fs::{self, OpenOptions};
use std::io::Write;
use tauri::menu::{CheckMenuItem, MenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WindowEvent};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

// Only record fixed lifecycle messages, not server output, URLs or credentials.
pub fn record(app: &AppHandle, event: &str) {
    eprintln!("[desktop] {event}");
    let Ok(dir) = app.path().app_log_dir() else {
        return;
    };
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("desktop.log");
    if path.metadata().is_ok_and(|m| m.len() > 128 * 1024) {
        let _ = fs::rename(&path, dir.join("previous.log"));
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let timestamp = OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .unwrap_or_default();
        let _ = writeln!(file, "{timestamp} {event}");
    }
}

pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn install_tray(app: &AppHandle) -> tauri::Result<()> {
    let pref = app.path().app_config_dir()?.join("minimize-to-tray");
    let minimize = CheckMenuItem::with_id(
        app,
        "minimize",
        "Minimize to tray",
        true,
        pref.is_file(),
        None::<&str>,
    )?;
    let menu = MenuBuilder::new(app)
        .text("show", "Show Pi Desktop")
        .text("hide", "Hide to tray")
        .item(&minimize)
        .separator()
        .text("reset-links", "Forget external link choices")
        .text("logs", "Open log folder")
        .text(crate::settings::MENU_ID, "Pi Desktop Settings…")
        .text("quit", "Quit Pi Desktop")
        .build()?;
    let checked = minimize.clone();
    TrayIconBuilder::new()
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Pi Desktop")
        .menu(&menu)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_tray_icon_event(|tray, event| {
            if !cfg!(target_os = "macos")
                && matches!(
                    event,
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                )
            {
                show(tray.app_handle());
            }
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "show" => show(app),
            "hide" => {
                if let Some(w) = app.get_window("main") {
                    let _ = w.hide();
                }
            }
            "minimize" => {
                let result = if checked.is_checked().unwrap_or(false) {
                    fs::create_dir_all(pref.parent().unwrap())
                        .and_then(|_| fs::write(&pref, b"enabled"))
                } else {
                    fs::remove_file(&pref)
                };
                if result.is_err() {
                    let _ = checked.set_checked(pref.is_file());
                    record(app, "Could not save tray preference");
                }
            }
            "reset-links" => crate::links::reset(app),
            "logs" => {
                if let Ok(dir) = app.path().app_log_dir() {
                    let _ = open::that_detached(dir);
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    if let Some(window) = app.get_window("main") {
        let w = window.clone();
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Resized(_) | WindowEvent::Focused(false))
                && w.is_minimized().unwrap_or(false)
                && minimize.is_checked().unwrap_or(false)
            {
                let _ = w.hide();
            }
        });
    }
    Ok(())
}
