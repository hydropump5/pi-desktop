use crate::{desktop, links};
use tauri::menu::{Menu, MenuItemBuilder};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder, Window};

pub const LABEL: &str = "settings";
pub const MENU_ID: &str = "desktop-settings";
const REPO: &str = "https://github.com/hydropump5/pi-desktop";

pub fn install_shortcut(window: &Window) -> tauri::Result<()> {
    let item = MenuItemBuilder::with_id(MENU_ID, "Pi Desktop Settings…")
        .accelerator("CmdOrCtrl+Comma")
        .build(window)?;
    #[cfg(not(target_os = "macos"))]
    {
        // Keep the local accelerator without a visible menu bar or a global hotkey.
        let shortcuts = tauri::menu::Submenu::with_items(window, "Pi Desktop", true, &[&item])?;
        window.set_menu(Menu::with_items(window, &[&shortcuts])?)?;
        window.hide_menu()?;
    }
    #[cfg(target_os = "macos")]
    {
        // Keep the native app, Edit and Window menus and their standard shortcuts.
        let app = window.app_handle();
        let menu = Menu::default(app)?;
        if let Some(app_menu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
            app_menu.remove_at(0)?; // Tauri's stock About dialog
            app_menu.prepend(&item)?;
        }
        app.set_menu(menu)?;
    }
    Ok(())
}

fn platform() -> String {
    let os = match std::env::consts::OS {
        "windows" => "Windows",
        "macos" => "macOS",
        "linux" => "Linux",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "ARM64",
        other => other,
    };
    format!("{os} {arch}")
}

fn details(version: &str) -> serde_json::Value {
    // Only release builds have a verified bundled runtime. Never label the
    // developer's Node on PATH or a sibling checkout with distribution pins.
    #[cfg(feature = "custom-protocol")]
    let runtime = serde_json::json!({
        "node": env!("PI_BUNDLED_NODE"),
        "piWeb": env!("PI_BUNDLED_WEB"),
        "piSdk": env!("PI_BUNDLED_SDK"),
    });
    #[cfg(not(feature = "custom-protocol"))]
    let runtime = serde_json::Value::Null;
    serde_json::json!({
        "version": version,
        "platform": platform(),
        "runtime": runtime,
        "repo": REPO,
        "license": include_str!("../../LICENSE"),
        "credits": include_str!("../../packaging/licenses/credits.txt"),
    })
}

#[derive(Debug, PartialEq)]
enum Navigation {
    Page,
    External,
    Close,
    Check,
    Download,
    ReviewRestart,
    RequestInstall,
    Discard,
    Notices,
    Automatic(bool),
    Deny,
}

fn navigation(url: &Url) -> Navigation {
    match url.as_str() {
        "http://tauri.localhost/settings.html" | "tauri://localhost/settings.html" => {
            Navigation::Page
        }
        "http://tauri.localhost/settings.html?close" | "tauri://localhost/settings.html?close" => {
            Navigation::Close
        }
        "http://tauri.localhost/settings.html?check" | "tauri://localhost/settings.html?check" => {
            Navigation::Check
        }
        "http://tauri.localhost/settings.html?download"
        | "tauri://localhost/settings.html?download" => Navigation::Download,
        "http://tauri.localhost/settings.html?discard"
        | "tauri://localhost/settings.html?discard" => Navigation::Discard,
        "http://tauri.localhost/settings.html?request-install"
        | "tauri://localhost/settings.html?request-install" => Navigation::RequestInstall,
        "http://tauri.localhost/settings.html?review-restart"
        | "tauri://localhost/settings.html?review-restart" => Navigation::ReviewRestart,
        "http://tauri.localhost/settings.html?notices"
        | "tauri://localhost/settings.html?notices" => Navigation::Notices,
        "http://tauri.localhost/settings.html?enable"
        | "tauri://localhost/settings.html?enable" => Navigation::Automatic(true),
        "http://tauri.localhost/settings.html?disable"
        | "tauri://localhost/settings.html?disable" => Navigation::Automatic(false),
        REPO => Navigation::External,
        link if link.strip_prefix(REPO) == Some("/releases/latest") => Navigation::External,
        _ => Navigation::Deny,
    }
}

fn open(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.show()?;
        window.unminimize()?;
        return window.set_focus();
    }
    let info = details(&app.package_info().version.to_string());
    let handle = app.clone();
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("settings.html".into()))
        .title("Pi Desktop Settings")
        .inner_size(700., 540.)
        .min_inner_size(340., 340.)
        .center()
        .prevent_overflow()
        // This is a separate local page, never the Pi Web window. No IPC or
        // general-purpose opener is exposed to either page.
        .initialization_script(format!("window.desktopInfo = {info};"))
        .on_page_load(|view, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                crate::updates::render(view.app_handle());
            }
        })
        .on_navigation(move |url| {
            match navigation(url) {
                Navigation::Page => return true,
                Navigation::External => links::request(&handle, url, LABEL),
                Navigation::Close => {
                    if let Some(window) = handle.get_webview_window(LABEL) {
                        let _ = window.close();
                    }
                }
                Navigation::Check => crate::updates::check(&handle, false),
                Navigation::Download => crate::updates::download(&handle),
                Navigation::ReviewRestart => crate::updates::review_restart(&handle),
                Navigation::RequestInstall => crate::updates::request_install(&handle),
                Navigation::Discard => crate::updates::discard(&handle),
                Navigation::Notices => {
                    // Load the large, build-specific document only on demand. No file path
                    // or document content comes from the webview.
                    #[cfg(feature = "custom-protocol")]
                    if let Some(window) = handle.get_webview_window(LABEL) {
                        let text = include_str!("../payload/THIRD_PARTY_NOTICES.txt");
                        let data = serde_json::json!(text);
                        let _ = window.eval(format!("window.showNotices({data})"));
                    }
                }
                Navigation::Automatic(enabled) => crate::updates::automatic(&handle, enabled),
                Navigation::Deny => {}
            }
            false
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    Ok(())
}

pub fn show(app: &AppHandle) {
    // WebView2 creation can deadlock in a synchronous menu callback.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = open(&app) {
            eprintln!("{error}");
            desktop::record(&app, "Could not open Pi Desktop Settings");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_settings_page_and_two_fixed_external_destinations_are_accepted() {
        let action = |s: &str| navigation(&Url::parse(s).unwrap());
        for origin in ["http://tauri.localhost", "tauri://localhost"] {
            assert_eq!(action(&format!("{origin}/settings.html")), Navigation::Page);
            assert_eq!(
                action(&format!("{origin}/settings.html?request-install")),
                Navigation::RequestInstall
            );
            assert_eq!(
                action(&format!("{origin}/settings.html?review-restart")),
                Navigation::ReviewRestart
            );
            assert_eq!(
                action(&format!("{origin}/settings.html?download")),
                Navigation::Download
            );
            assert_eq!(
                action(&format!("{origin}/settings.html?discard")),
                Navigation::Discard
            );
            assert_eq!(
                action(&format!("{origin}/settings.html?notices")),
                Navigation::Notices
            );
            assert_eq!(
                action(&format!("{origin}/settings.html?check")),
                Navigation::Check
            );
            assert_eq!(
                action(&format!("{origin}/settings.html?enable")),
                Navigation::Automatic(true)
            );
            assert_eq!(
                action(&format!("{origin}/settings.html?disable")),
                Navigation::Automatic(false)
            );
            assert_eq!(
                action(&format!("{origin}/settings.html?close")),
                Navigation::Close
            );
        }
        assert_eq!(action(REPO), Navigation::External);
        assert_eq!(
            action(&format!("{REPO}/releases/latest")),
            Navigation::External
        );
        for blocked in [
            "http://127.0.0.1:30142/settings.html",
            "tauri://localhost/index.html",
            "tauri://localhost/settings.html?install",
            "tauri://localhost/settings.html?request-install&approved=1",
            "http://127.0.0.1:30142/settings.html?request-install",
            "tauri://localhost/settings.html?review-restart&install=true",
            "http://127.0.0.1:30142/settings.html?review-restart",
            "tauri://localhost/settings.html?download&url=https://example.org",
            "tauri://localhost/settings.html?download#v1.0.0",
            "http://127.0.0.1:30142/settings.html?download",
            "tauri://localhost/settings.html?discard&file=example",
            "tauri://localhost/settings.html?notices&file=LICENSE",
            "tauri://localhost/settings.html?private",
            "http://127.0.0.1:30142/settings.html?private",
            "tauri://localhost/settings.html?check&url=https://example.org",
            "http://127.0.0.1:30142/settings.html?enable",
            "https://github.com/hydropump5/pi-desktop/releases/latest?token=example",
            "https://github.com/hydropump5/pi-desktop/releases/download/example",
            "https://user@github.com/hydropump5/pi-desktop",
            "https://example.org/settings.html",
            "file:///settings.html",
        ] {
            assert_eq!(action(blocked), Navigation::Deny, "{blocked}");
        }
    }

    #[test]
    fn desktop_version_is_not_a_runtime_or_release_feed_version() {
        let info = details("9.8.7");
        assert_eq!(info["version"], "9.8.7");
        assert!(info["license"].as_str().unwrap().starts_with("MIT License"));
        assert!(info["credits"].as_str().unwrap().contains("web-push"));
        assert_eq!(info["repo"], REPO);
        assert_eq!(info["platform"], platform());
        #[cfg(not(feature = "custom-protocol"))]
        assert!(info["runtime"].is_null());
        #[cfg(feature = "custom-protocol")]
        for key in ["node", "piWeb", "piSdk"] {
            assert!(info["runtime"][key].as_str().is_some_and(|v| !v.is_empty()));
        }
    }
}
