//! Windows x64 only. Every attempt needs fresh native consent, release metadata and activity checks.
use super::{check_work, discover, download, render, Offer, State};
use crate::{runtime::Runtime, settings};
use semver::Version;
use std::{
    fs,
    io::Write,
    os::windows::ffi::OsStrExt,
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager};
use windows_sys::core::w;
use windows_sys::Win32::{Storage::FileSystem::GetDiskFreeSpaceExW, UI::Controls::*};

const DEFER: &str = "The update is still downloaded. You can install it later or discard it.";
const FAILED: &str = "The update could not start. Quit and reopen Pi Desktop. If needed, use the official installer.";
const INTERRUPTED: &str = "The previous update did not finish. Check your installed version and try again or use the official installer.";
const PENDING: &str = "pending-update.json";

fn confirm(app: &AppHandle, version: &Version) -> bool {
    let Some(parent) = app.get_window(settings::LABEL).and_then(|w| w.hwnd().ok()) else {
        return false;
    };
    let title: Vec<_> = format!("Install Pi Desktop {version} and restart?")
        .encode_utf16()
        .chain([0])
        .collect();
    const INSTALL: i32 = 101;
    const LATER: i32 = 102;
    let buttons = [
        TASKDIALOG_BUTTON {
            nButtonID: INSTALL,
            pszButtonText: w!("Install and restart"),
        },
        TASKDIALOG_BUTTON {
            nButtonID: LATER,
            pszButtonText: w!("Later"),
        },
    ];
    let config = TASKDIALOGCONFIG {
        cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: parent.0,
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW,
        pszWindowTitle: w!("Pi Desktop — Update"),
        pszMainInstruction: title.as_ptr(),
        pszContent: w!("Pi Desktop will close, including the tray session. Finish agents and background tasks, close terminals and save unsent messages first."),
        pszVerificationText: w!("I have finished my work and saved my changes."),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        nDefaultButton: LATER,
        ..Default::default()
    };
    let (mut button, mut saved) = (0, 0);
    // SAFETY: the parent, title, buttons and output parameters live through the synchronous dialog.
    let status =
        unsafe { TaskDialogIndirect(&config, &mut button, std::ptr::null_mut(), &mut saved) };
    status >= 0 && button == INSTALL && saved != 0
}

pub(super) fn request(app: &AppHandle) {
    let Some(offer) = app
        .state::<Mutex<State>>()
        .lock()
        .unwrap()
        .begin_review(true)
    else {
        return;
    };
    render(app);
    let app = app.clone();
    // Leave the navigation callback before showing a modal dialog. No locks over the prompt.
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let attempt = offer.clone();
        let dispatched = app.run_on_main_thread(move || {
            if !confirm(&handle, &attempt.version) {
                defer(&handle, &attempt);
                return;
            }
            let verified = handle
                .state::<Mutex<State>>()
                .lock()
                .unwrap()
                .claim_install(&attempt);
            if let Some(verified) = verified {
                render(&handle);
                tauri::async_runtime::spawn(run(handle, attempt, verified));
            }
        });
        if dispatched.is_err() {
            defer(&app, &offer);
        }
    });
}

fn defer(app: &AppHandle, offer: &Arc<Offer>) {
    app.state::<Mutex<State>>()
        .lock()
        .unwrap()
        .finish_review(offer, Ok(DEFER));
    render(app);
}

enum Failure {
    Retry(&'static str),
    Reject(&'static str),
    Restart,
}

async fn run(app: AppHandle, offer: Arc<Offer>, verified: Arc<download::Verified>) {
    // On Windows the plugin exits the process on successful handoff. Only failures return.
    let failure = match app.get_window("main") {
        Some(window)
            if window.is_enabled().unwrap_or(false) && window.set_enabled(false).is_ok() =>
        {
            // Keep the main UI from accepting new work between confirmation and handoff.
            let result = attempt(&app, &offer, verified).await;
            let _ = window.set_enabled(true);
            result.err().unwrap_or(Failure::Restart)
        }
        _ => Failure::Retry(super::activity::UNKNOWN),
    };
    let restart = matches!(failure, Failure::Restart);
    let result = match failure {
        Failure::Retry(message) => Ok(message),
        Failure::Reject(message) => Err(message),
        Failure::Restart => Err(FAILED),
    };
    {
        let state = app.state::<Mutex<State>>();
        let mut state = state.lock().unwrap();
        state.installing = false;
        state.finish_review(&offer, result);
    }
    if restart {
        if let Some(view) = app.get_webview("main") {
            crate::failure(&view, FAILED);
        }
    }
    render(&app);
}

async fn attempt(
    app: &AppHandle,
    offer: &Arc<Offer>,
    verified: Arc<download::Verified>,
) -> Result<(), Failure> {
    use Failure::*;
    // Tauri forwards launch arguments to NSIS. Do not replay a custom invocation.
    if app.env().args_os.len() != 1 {
        return Err(Retry(
            "Reopen Pi Desktop without command-line arguments to install this update.",
        ));
    }
    let handle = app.clone();
    let pin = offer.clone();
    let package = verified.clone();
    let update = tauri::async_runtime::spawn_blocking(move || {
        download::signed_update(&handle, &pin, &package)
    })
    .await
    .map_err(|_| Reject("Could not verify the download. Check for updates again."))?
    .map_err(Reject)?;
    if discover(&app.package_info().version)
        .await
        .map_err(Retry)?
        .as_ref()
        != Some(offer.as_ref())
    {
        return Err(Reject(download::CHANGED));
    }
    // This is a minimum for the plugin's temporary EXE, not a guarantee that NSIS can finish.
    if !space_for(&std::env::temp_dir(), verified.bytes.len() as u64) {
        return Err(Retry(
            "Check free space and permissions in your temporary folder before retrying.",
        ));
    }
    check_work(app).await.map_err(Retry)?;
    let handle = app.clone();
    let target = offer.version.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = handle
            .path()
            .app_config_dir()
            .map_err(|_| Retry("Could not access update settings."))?;
        record(&dir, &handle.package_info().version, &target).map_err(|_| {
            Retry("Could not save recovery information. Check free space and permissions.")
        })?;
        let runtime = handle.state::<Mutex<Option<Runtime>>>();
        let stopped = runtime
            .lock()
            .unwrap()
            .as_mut()
            .ok_or(Restart)?
            .stop_for_update()
            .map_err(|_| Restart)?;
        if !stopped {
            let _ = fs::remove_file(dir.join(PENDING));
            return Err(Retry(super::activity::UNKNOWN));
        }
        // Keep the plugin's cleanup callback. install verifies the same bytes again.
        update.install(&verified.bytes).map_err(|_| Restart)
    })
    .await
    .unwrap_or(Err(Restart))
}

fn space_for(folder: &Path, bytes: u64) -> bool {
    let path: Vec<_> = folder.as_os_str().encode_wide().chain([0]).collect();
    let mut available = 0;
    // SAFETY: path is NUL-terminated and available is a writable u64.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    ok != 0 && available >= bytes
}

// This marker is only for reporting an interrupted handoff. Never execute or resume from it.
fn record(dir: &Path, from: &Version, to: &Version) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let mut file = fs::File::create(dir.join(PENDING))?;
    let marker = serde_json::json!({"from":from.to_string(),"to":to.to_string()});
    file.write_all(marker.to_string().as_bytes())?;
    file.sync_all()
}

pub(super) fn recover(app: &AppHandle) -> Option<&'static str> {
    let dir = app.path().app_config_dir().ok()?;
    recovery(&dir, &app.package_info().version)
}

fn recovery(dir: &Path, current: &Version) -> Option<&'static str> {
    let path = dir.join(PENDING);
    let meta = match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Ok(meta) => meta,
        _ => return Some(INTERRUPTED),
    };
    if !meta.is_file() || meta.len() > 1024 {
        return Some(INTERRUPTED);
    }
    let marker = fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
    if !marker.is_some_and(|m| {
        m["to"] == current.to_string()
            && m["from"]
                .as_str()
                .and_then(|s| Version::parse(s).ok())
                .is_some_and(|v| v < *current)
    }) {
        return Some(INTERRUPTED);
    }
    if fs::remove_file(path).is_err() {
        return Some(
            "Could not clear the update recovery record. Check settings folder permissions.",
        );
    }
    Some("Update complete. The new runtime started and signed in successfully.")
}

#[test]
fn recovery_only_clears_after_the_expected_upgrade() {
    let dir = std::env::temp_dir().join(format!("pi-desktop-recovery-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let a = Version::new(1, 2, 3);
    let b = Version::new(1, 2, 4);
    assert_eq!(recovery(&dir, &a), None);
    record(&dir, &a, &b).unwrap();
    assert_eq!(recovery(&dir, &a), Some(INTERRUPTED));
    assert!(recovery(&dir, &b).unwrap().starts_with("Update complete"));
    assert_eq!(recovery(&dir, &b), None);
    fs::write(dir.join(PENDING), b"{").unwrap();
    assert_eq!(recovery(&dir, &b), Some(INTERRUPTED));
    fs::remove_dir_all(dir).unwrap();
}
