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
    _job: std::os::windows::io::OwnedHandle,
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
            _job: job,
        };
        runtime
            .child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"start\n")?;
        Ok((runtime, output))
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
