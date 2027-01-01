use std::io::{self, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdout, Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

// A stable origin preserves WebView storage across launches, while avoiding
// Pi Web's default browser port (30141). Never reuse someone else's listener.
pub const PORT: u16 = 30142;

pub struct Runtime {
    child: Child,
    #[cfg(windows)]
    job: std::os::windows::io::OwnedHandle,
    #[cfg(windows)]
    session: Option<reqwest::header::HeaderValue>,
}

#[cfg(not(feature = "custom-protocol"))]
fn command(_: &tauri::AppHandle) -> io::Result<(Command, PathBuf)> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_owned();
    let mut cmd = Command::new("node");
    if std::env::args_os().any(|arg| arg == "--local") {
        let source = std::env::var_os("PI_DESKTOP_SOURCE")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| root.join("../pi-web"));
        // Node resolves relative paths from the desktop root. Rust's Windows
        // canonicalize() produces a verbatim path that Turbopack cannot use.
        cmd.env("PI_DESKTOP_SOURCE", source);
    } else {
        cmd.env_remove("PI_DESKTOP_SOURCE");
    }
    Ok((cmd, root))
}

#[cfg(feature = "custom-protocol")]
fn command(app: &tauri::AppHandle) -> io::Result<(Command, PathBuf)> {
    use crate::{bundle, desktop};
    use tauri::Manager;
    desktop::record(app, env!("PI_RUNTIME_VERSIONS"));
    let resources = app.path().resource_dir().map_err(io::Error::other)?;
    let cache = app
        .path()
        .app_local_data_dir()
        .map_err(io::Error::other)?
        .join("runtimes");
    let root = bundle::prepare(
        &resources.join("payload/runtime.tar.gz"),
        &cache,
        env!("PI_RUNTIME_SHA256"),
    )?;
    let node = root.join(bundle::NODE);
    // Pi uses this exact executable. Keep project tooling ahead of our fallback
    // npm/npx so a user's own Node version remains the project default.
    let mut path: Vec<_> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    path.push(node.parent().unwrap().to_owned());
    let mut cmd = Command::new(node);
    cmd.env(
        "PATH",
        std::env::join_paths(path).map_err(io::Error::other)?,
    )
    .env_remove("PI_DESKTOP_SOURCE")
    .env_remove("NODE_PATH")
    .env_remove("NODE_OPTIONS");
    Ok((cmd, root))
}

impl Runtime {
    pub fn start(app: &tauri::AppHandle) -> io::Result<(Self, ChildStdout)> {
        let (mut cmd, root) = command(app)?;
        cmd.arg(root.join("runtime/server.cjs"))
            .arg(PORT.to_string())
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn()?;
        #[cfg(windows)]
        let job = crate::windows_job::supervise(&child).inspect_err(|_| {
            let _ = child.kill();
            let _ = child.wait();
        })?;
        let output = child.stdout.take().unwrap();
        let mut runtime = Self {
            child,
            #[cfg(windows)]
            job,
            #[cfg(windows)]
            session: None,
        };
        runtime
            .child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"start\n")?;
        Ok((runtime, output))
    }

    #[cfg(windows)]
    pub fn remember_session(&mut self, token: &str) {
        // Same private pipe as the WebView login. Never read credentials back from a page.
        if let Ok(mut cookie) =
            reqwest::header::HeaderValue::from_str(&format!("pi_web_session={token}"))
        {
            cookie.set_sensitive(true);
            self.session = Some(cookie);
        }
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    pub fn stop_for_update(&mut self) -> io::Result<bool> {
        let stopped = crate::windows_job::stop_for_update(&self.job, &mut self.child, PORT);
        if self.child.stdin.is_some() {
            // The last job check vetoed the request. Preserve the session and UI.
            return Ok(false);
        }
        self.session = None;
        stopped.map(|()| true)
    }

    pub fn shutdown_requested(&self) -> bool {
        self.child.stdin.is_none()
    }

    #[cfg(not(windows))]
    pub fn update_session(&mut self) -> Option<(reqwest::header::HeaderValue, bool)> {
        None
    }

    #[cfg(windows)]
    pub fn update_session(&mut self) -> Option<(reqwest::header::HeaderValue, bool)> {
        if self.child.try_wait().ok()?.is_some() {
            return None;
        }
        Some((
            self.session.clone()?,
            crate::windows_job::runtime_only(&self.job, &self.child).ok()?,
        ))
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        // EOF asks the supervisor to stop Pi Web before process-tree cleanup.
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline && matches!(self.child.try_wait(), Ok(None)) {
            sleep(Duration::from_millis(50));
        }
        #[cfg(unix)]
        // SAFETY: process_group(0) above creates a dedicated group for this child.
        unsafe {
            libc::killpg(self.child.id() as i32, libc::SIGKILL);
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
