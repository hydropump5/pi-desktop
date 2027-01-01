use std::ffi::OsString;
use std::io;
use std::mem::size_of_val;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::process::Child;
use std::ptr::null;
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

/// A veto for unexpected descendants, not proof that the agents are idle.
pub fn active_processes(job: &OwnedHandle) -> io::Result<u32> {
    let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
    // SAFETY: the caller owns the job for the duration of the query. The output
    // structure and its size match JobObjectBasicAccountingInformation.
    let ok = unsafe {
        QueryInformationJobObject(
            job.as_raw_handle(),
            JobObjectBasicAccountingInformation,
            (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
            size_of_val(&info) as u32,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(info.ActiveProcesses)
}

fn image(process: &impl AsRawHandle) -> io::Result<PathBuf> {
    let mut buffer = vec![0u16; 32768];
    let mut len = buffer.len() as u32;
    // SAFETY: the handle is borrowed, and len is the writable UTF-16 capacity.
    if unsafe {
        QueryFullProcessImageNameW(
            process.as_raw_handle(),
            PROCESS_NAME_WIN32,
            buffer.as_mut_ptr(),
            &mut len,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(OsString::from_wide(&buffer[..len as usize]).into())
}

fn expected_members(images: &[PathBuf], node: &Path, console: &Path) -> bool {
    let is_console = |path: &Path| path.as_os_str().eq_ignore_ascii_case(console.as_os_str());
    matches!(images.len(), 3 | 4)
        && images.iter().filter(|p| *p == node).count() == 3
        && images.iter().all(|p| p == node || is_console(p))
}

/// A hidden Windows console may add one system conhost to the three Node processes.
/// Inspect only this job, not unrelated desktop processes. Never learn a baseline from
/// a running session: an extension or terminal could already be active.
pub fn runtime_only(job: &OwnedHandle, supervisor: &Child) -> io::Result<bool> {
    // JobObjectBasicProcessIdList has a variable-length trailing ULONG_PTR array.
    #[repr(C)]
    #[derive(Default)]
    struct Members {
        assigned: u32,
        returned: u32,
        ids: [usize; 4],
    }
    let count = active_processes(job)?;
    if !(3..=4).contains(&count) {
        return Ok(false);
    }
    let mut members = Members::default();
    // SAFETY: Members has the Win32 layout and the buffer size includes all four slots.
    if unsafe {
        QueryInformationJobObject(
            job.as_raw_handle(),
            JobObjectBasicProcessIdList,
            (&mut members as *mut Members).cast(),
            size_of_val(&members) as u32,
            std::ptr::null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    if members.assigned != count || members.returned != count {
        return Ok(false);
    }
    let ids = &members.ids[..count as usize];
    if !ids.contains(&(supervisor.id() as usize)) {
        return Ok(false);
    }
    let mut directory = [0u16; 260];
    // SAFETY: directory has the supplied writable capacity in UTF-16 units.
    let len =
        unsafe { GetSystemDirectoryW(directory.as_mut_ptr(), directory.len() as u32) } as usize;
    if len == 0 || len >= directory.len() {
        return Ok(false);
    }
    let console = PathBuf::from(OsString::from_wide(&directory[..len])).join("conhost.exe");
    let node = image(supervisor)?;
    let mut images = Vec::new();
    for &pid in ids {
        // SAFETY: request only query access; each successful handle is owned exactly once.
        let process = unsafe {
            let raw = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid as u32);
            if raw.is_null() {
                return Err(io::Error::last_os_error());
            }
            OwnedHandle::from_raw_handle(raw)
        };
        images.push(image(&process)?);
    }
    Ok(expected_members(&images, &node, &console) && active_processes(job)? == count)
}

#[test]
fn extra_member_must_be_the_system_console_host() {
    let node = Path::new(r"C:\runtime\node.exe");
    let host = Path::new(r"C:\Windows\System32\conhost.exe");
    let mut members = vec![node.to_owned(); 3];
    assert!(expected_members(&members, node, host));
    for extra in [
        node,
        Path::new(r"C:\other\conhost.exe"),
        Path::new(r"C:\tools\shell.exe"),
    ] {
        members.push(extra.into());
        assert!(!expected_members(&members, node, host));
        members.pop();
    }
    members.push(host.into());
    assert!(expected_members(&members, node, host));
    members[0] = host.into();
    assert!(!expected_members(&members, node, host));
}

/// The caller must first confirm consent and check Pi Web activity. EOF is the only
/// shutdown request. Never drop the job, kill a process or launch on a timeout.
#[cfg(target_arch = "x86_64")]
pub fn stop_for_update(job: &OwnedHandle, child: &mut Child, port: u16) -> io::Result<()> {
    use std::time::{Duration, Instant};
    if child.try_wait()?.is_some() || !runtime_only(job, child)? {
        return Err(io::Error::other("Runtime changed before shutdown"));
    }
    drop(
        child
            .stdin
            .take()
            .ok_or_else(|| io::Error::other("Supervisor unavailable"))?,
    );
    let deadline = Instant::now() + Duration::from_secs(15);
    while child.try_wait()?.is_none() || active_processes(job)? != 0 {
        if Instant::now() >= deadline {
            return Err(io::ErrorKind::TimedOut.into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    // Even after the supervisor exits a different listener could have taken the port.
    std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))?;
    Ok(())
}

/// The child waits on stdin until it belongs to this job. Closing the last job
/// handle also cleans up Node, Next and terminal descendants after a crash.
pub fn supervise(child: &Child) -> io::Result<OwnedHandle> {
    // SAFETY: the new, non-inherited job handle is owned here. Both handles
    // and the limits buffer stay alive for the duration of the Win32 calls.
    unsafe {
        let raw = CreateJobObjectW(null(), null());
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(raw);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of_val(&limits) as u32,
        ) == 0
            || AssignProcessToJobObject(raw, child.as_raw_handle()) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }
}
