use crate::desktop::record;
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager, Url};

const FILE: &str = "external-links.json";
static PROMPT_ACTIVE: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy)]
struct Choice {
    open: bool,
    remember: bool,
}

// Validate before looking up preferences. Never save a path, query or fragment:
// links may contain sign-in codes and other private data.
fn site(url: &Url) -> Option<String> {
    (matches!(url.scheme(), "https" | "http")
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && !crate::allowed(url)
        && url.host_str() != Some("tauri.localhost"))
    .then(|| url.origin().ascii_serialization())
}

fn load(dir: &Path) -> BTreeMap<String, bool> {
    fs::read(dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save(dir: &Path, origin: String, open: bool) -> io::Result<()> {
    let mut choices = load(dir);
    choices.insert(origin, open);
    fs::create_dir_all(dir)?;
    let temp = dir.join("external-links.json.tmp");
    fs::write(&temp, serde_json::to_vec_pretty(&choices)?)?;
    fs::rename(temp, dir.join(FILE))
}

fn forget(dir: &Path) -> io::Result<()> {
    match fs::remove_file(dir.join(FILE)) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

pub fn reset(app: &AppHandle) {
    if !app
        .path()
        .app_config_dir()
        .is_ok_and(|dir| forget(&dir).is_ok())
    {
        record(app, "Could not clear external link choices");
    }
}

pub fn request(app: &AppHandle, url: &Url, source: &'static str) {
    let Some(origin) = site(url) else { return };
    let app = app.clone();
    let target = url.to_string();
    // Return from the WebView callback before running a native modal dialog.
    // Keep preference reads, writes and tray resets on the UI thread.
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let _ = handle.run_on_main_thread(move || {
            let dir = app.path().app_config_dir().ok();
            let saved = dir
                .as_ref()
                .and_then(|path| load(path).get(&origin).copied());
            let open = match saved {
                Some(open) => open,
                None => {
                    if PROMPT_ACTIVE.swap(true, Ordering::AcqRel) {
                        return;
                    }
                    let answer = prompt(&app, source, &target, &origin);
                    PROMPT_ACTIVE.store(false, Ordering::Release);
                    let Some(choice) = answer else { return };
                    if choice.remember
                        && !dir.is_some_and(|dir| save(&dir, origin, choice.open).is_ok())
                    {
                        record(&app, "Could not save external link choice");
                    }
                    choice.open
                }
            };
            if open && open::that_detached(&target).is_err() {
                record(&app, "Could not open browser");
            }
        });
    });
}

#[cfg(windows)]
fn prompt(app: &AppHandle, source: &str, target: &str, origin: &str) -> Option<Choice> {
    use windows_sys::core::w;
    use windows_sys::Win32::UI::Controls::*;
    const OPEN: i32 = 101;
    const CANCEL: i32 = 102;
    let parent = app.get_window(source)?.hwnd().ok()?;
    let content: Vec<_> = target.encode_utf16().chain([0]).collect();
    let label: Vec<_> = format!("Remember this choice for {origin}")
        .encode_utf16()
        .chain([0])
        .collect();
    let buttons = [
        TASKDIALOG_BUTTON {
            nButtonID: OPEN,
            pszButtonText: w!("Open"),
        },
        TASKDIALOG_BUTTON {
            nButtonID: CANCEL,
            pszButtonText: w!("Cancel"),
        },
    ];
    let config = TASKDIALOGCONFIG {
        cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: parent.0,
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW,
        pszWindowTitle: w!("Pi Desktop — External link"),
        pszMainInstruction: w!("Open this link in your default browser?"),
        pszContent: content.as_ptr(),
        pszVerificationText: label.as_ptr(),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        nDefaultButton: CANCEL,
        ..Default::default()
    };
    let (mut result, mut checked) = (0, 0);
    // SAFETY: buffers, buttons and out parameters live through the synchronous call.
    let status =
        unsafe { TaskDialogIndirect(&config, &mut result, std::ptr::null_mut(), &mut checked) };
    if status < 0 {
        record(app, "Could not show link confirmation");
        return None;
    }
    // Escape and the title-bar X return IDCANCEL, not our explicit Cancel button.
    matches!(result, OPEN | CANCEL).then_some(Choice {
        open: result == OPEN,
        remember: checked != 0,
    })
}

#[cfg(target_os = "macos")]
fn prompt(_: &AppHandle, _: &str, target: &str, origin: &str) -> Option<Choice> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSAlert, NSAlertFirstButtonReturn, NSAlertSecondButtonReturn, NSControlStateValueOn,
    };
    use objc2_foundation::NSString;
    let alert = NSAlert::new(MainThreadMarker::new()?);
    alert.setMessageText(&NSString::from_str(
        "Open this link in your default browser?",
    ));
    alert.setInformativeText(&NSString::from_str(target));
    alert.addButtonWithTitle(&NSString::from_str("Open"));
    alert.addButtonWithTitle(&NSString::from_str("Cancel"));
    alert.setShowsSuppressionButton(true);
    let check = alert.suppressionButton()?;
    check.setTitle(&NSString::from_str(&format!(
        "Remember this choice for {origin}"
    )));
    let response = alert.runModal();
    (response == NSAlertFirstButtonReturn || response == NSAlertSecondButtonReturn).then_some(
        Choice {
            open: response == NSAlertFirstButtonReturn,
            remember: check.state() == NSControlStateValueOn,
        },
    )
}

#[cfg(target_os = "linux")]
fn prompt(app: &AppHandle, source: &str, target: &str, origin: &str) -> Option<Choice> {
    use gtk::{
        prelude::*, ButtonsType, CheckButton, DialogFlags, MessageDialog, MessageType, ResponseType,
    };
    let parent = app.get_window(source)?.gtk_window().ok()?;
    let dialog = MessageDialog::new(
        Some(&parent),
        DialogFlags::MODAL | DialogFlags::DESTROY_WITH_PARENT,
        MessageType::Question,
        ButtonsType::None,
        "Open this link in your default browser?",
    );
    dialog.set_secondary_text(Some(target));
    dialog.add_button("Cancel", ResponseType::Cancel);
    dialog.add_button("Open", ResponseType::Accept);
    dialog.set_default_response(ResponseType::Cancel);
    let check = CheckButton::with_label(&format!("Remember this choice for {origin}"));
    dialog.content_area().add(&check);
    dialog.show_all();
    let response = dialog.run();
    let remember = check.is_active();
    dialog.close();
    matches!(response, ResponseType::Accept | ResponseType::Cancel).then_some(Choice {
        open: response == ResponseType::Accept,
        remember,
    })
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn prompt(app: &AppHandle, _: &str, _: &str, _: &str) -> Option<Choice> {
    record(
        app,
        "External link prompts are not supported on this platform",
    );
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    fn key(url: &str) -> Option<String> {
        site(&Url::parse(url).unwrap())
    }

    #[test]
    fn only_web_links_without_credentials_can_prompt() {
        for target in ["https://example.org/docs", "http://localhost:8000/"] {
            assert!(key(target).is_some());
        }
        for target in [
            "file:///tmp/demo",
            "javascript:alert(1)",
            "mailto:a@example.org",
            "https://user:pass@example.org",
            "http://127.0.0.1:30142/",
            "http://tauri.localhost/",
        ] {
            assert!(key(target).is_none());
        }
    }

    #[test]
    fn decisions_persist_by_origin_only_and_can_be_reset() {
        let dir = std::env::temp_dir().join(format!("pi-link-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let origin = key("https://EXAMPLE.org:443/private?code=secret#section").unwrap();
        assert_eq!(origin, "https://example.org");
        save(&dir, origin, true).unwrap();
        save(&dir, key("https://other.org").unwrap(), false).unwrap();
        let saved = load(&dir);
        assert_eq!(
            saved.get(&key("https://example.org/other").unwrap()),
            Some(&true)
        );
        assert_eq!(saved.get("https://other.org"), Some(&false));
        for url in [
            "http://example.org",
            "https://sub.example.org",
            "https://example.org:8443",
        ] {
            assert!(!saved.contains_key(&key(url).unwrap()));
        }
        assert!(!fs::read_to_string(dir.join(FILE))
            .unwrap()
            .contains("secret"));
        forget(&dir).unwrap();
        assert!(load(&dir).is_empty());
        fs::write(dir.join(FILE), b"invalid").unwrap();
        assert!(load(&dir).is_empty());
        fs::remove_dir_all(dir).unwrap();
    }
}
