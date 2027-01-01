#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(any(feature = "custom-protocol", test))]
mod bundle;
mod desktop;
mod links;
mod runtime;
mod settings;
mod shell;
mod updates;
#[cfg(windows)]
mod windows_job;

use runtime::{Runtime, PORT};
use std::io::{BufRead, BufReader};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::webview::{Cookie, NewWindowResponse};
use tauri::{Manager, RunEvent, Url, Webview, WebviewBuilder, WebviewUrl};
use tauri_plugin_window_state::StateFlags;

fn allowed(url: &Url) -> bool {
    matches!(
        (url.scheme(), url.host_str(), url.port()),
        ("http", Some("127.0.0.1"), Some(PORT))
            | ("http", Some("tauri.localhost"), None)
            | ("tauri", Some("localhost"), None)
    )
}

fn open_session(window: &Webview, token: String) -> tauri::Result<()> {
    let cookie = Cookie::build(("pi_web_session", token))
        .domain("127.0.0.1")
        .path("/")
        .http_only(true)
        .build();
    window.set_cookie(cookie)?;
    window.navigate(Url::parse(&format!("http://127.0.0.1:{PORT}/")).unwrap())
}

fn failure(window: &Webview, reason: &str) {
    let app = window.app_handle();
    if app.state::<AtomicBool>().load(Ordering::Acquire) {
        return;
    }
    desktop::record(app, reason);
    let _ = window.window().set_title("Pi Desktop — server stopped");
    let mut url = Url::parse(if cfg!(windows) {
        "http://tauri.localhost/error.html"
    } else {
        "tauri://localhost/error.html"
    })
    .unwrap();
    url.set_fragment(Some(reason));
    let _ = window.navigate(url);
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            desktop::show(app)
        }))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&[settings::LABEL])
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .on_menu_event(|app, event| {
            if event.id().as_ref() == settings::MENU_ID {
                settings::show(app);
            }
        })
        .manage(AtomicBool::new(false))
        .manage(Mutex::new(None::<Runtime>))
        .setup(|app| {
            let popup = app.handle().clone();
            let navigation = app.handle().clone();
            let content = WebviewBuilder::new("main", WebviewUrl::default())
                .on_navigation(move |url| {
                    if allowed(url) {
                        return true;
                    }
                    links::request(&navigation, url, "main");
                    false
                })
                .on_new_window(move |url, _| {
                    links::request(&popup, &url, "main");
                    NewWindowResponse::Deny
                });
            let window = shell::build(app, content)?;
            updates::init(app.handle());
            desktop::record(app.handle(), "Starting Pi Desktop");
            if let Err(error) = desktop::install_tray(app.handle()) {
                eprintln!("{error}");
                desktop::record(app.handle(), "Tray unavailable; using window only");
            }
            // First launch may unpack thousands of files. Keep the window responsive.
            std::thread::spawn(move || {
                let app = window.app_handle();
                let (runtime, output) = match Runtime::start(app) {
                    Ok(runtime) => runtime,
                    Err(error) => {
                        eprintln!("{error}");
                        let message = if cfg!(feature = "custom-protocol") {
                            "Could not prepare the bundled runtime. Check available disk space or reinstall Pi Desktop."
                        } else {
                            "Node.js could not start. Check that Node 24 is on PATH."
                        };
                        failure(&window, message);
                        return;
                    }
                };
                {
                    let mut state = app.state::<Mutex<Option<Runtime>>>().inner().lock().unwrap();
                    if app.state::<AtomicBool>().load(Ordering::Acquire) {
                        return;
                    }
                    *state = Some(runtime);
                }
                let mut lines = BufReader::new(output).lines();
                let message = match lines.next() {
                    Some(Ok(line)) if line.starts_with("v1.") => {
                        #[cfg(windows)]
                        if cfg!(all(feature = "custom-protocol", target_arch = "x86_64")) {
                            if let Some(runtime) = app.state::<Mutex<Option<Runtime>>>().lock().unwrap().as_mut() {
                                runtime.remember_session(&line);
                            }
                        }
                        if open_session(&window, line).is_err() {
                            "The window could not open the authenticated session.".to_string()
                        } else {
                            desktop::record(window.app_handle(), "Pi Web authenticated");
                            #[cfg(all(windows, target_arch = "x86_64"))]
                            updates::authenticated(app);
                            let _ = lines.next();
                            let runtime = app.state::<Mutex<Option<Runtime>>>();
                            if runtime.lock().unwrap().as_ref().is_some_and(Runtime::shutdown_requested) {
                                return;
                            }
                            "The Pi Web server stopped unexpectedly.".to_string()
                        }
                    }
                    Some(Ok(line)) if line == "PORT_BUSY" => format!(
                        "Port {PORT} is already in use. Close the other server before restarting."
                    ),
                    Some(Ok(line)) if line == "SOURCE_MISSING" => {
                        if cfg!(feature = "custom-protocol") {
                            "Bundled Pi Web is missing. Reinstall Pi Desktop.".to_string()
                        } else {
                            "Pi Web was not found. Check the checkout path and run npm ci.".to_string()
                        }
                    }
                    Some(Ok(line)) if line == "LOGIN_FAILED" => "Pi Web started but sign-in failed.".to_string(),
                    Some(Ok(line)) if line == "TIMEOUT" => "Pi Web took more than 90 seconds to start.".to_string(),
                    _ => "Pi Web could not start. Check the launch terminal for details.".to_string(),
                };
                failure(&window, &message);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("could not start Pi Desktop");
    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        if matches!(event, RunEvent::Reopen { .. }) {
            desktop::show(app);
        }
        // Do not race the explicit update handoff with ordinary quit / Runtime::drop.
        match &event {
            RunEvent::ExitRequested { api, .. } if updates::installing(app) => api.prevent_exit(),
            RunEvent::WindowEvent { event: tauri::WindowEvent::CloseRequested { api, .. }, .. }
                if updates::installing(app) => api.prevent_close(),
            _ => (),
        }
        // Closing the main window must still shut down Pi Web if Settings is open.
        if matches!(&event, RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } if label == "main") {
            if let Some(settings) = app.get_webview_window(settings::LABEL) {
                let _ = settings.destroy();
            }
        }
        if matches!(event, RunEvent::Exit) {
            app.state::<AtomicBool>().store(true, Ordering::Release);
            desktop::record(app, "Stopping Pi Desktop");
            app.state::<Mutex<Option<Runtime>>>().lock().unwrap().take();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restricts_navigation_to_desktop_origins() {
        for url in [
            "http://127.0.0.1:30142/",
            "tauri://localhost/",
            "http://tauri.localhost/",
        ] {
            assert!(allowed(&Url::parse(url).unwrap()));
        }
        for url in [
            "https://example.org/",
            "http://127.0.0.1:30141/",
            "http://127.0.0.1:30142@example.org/",
            "file:///etc/hosts",
        ] {
            assert!(!allowed(&Url::parse(url).unwrap()));
        }
    }
}
