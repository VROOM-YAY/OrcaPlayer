//! Child processes (FFmpeg, ffprobe): started without a console window, collected with a
//! timeout, and tied to the app so none of them lingers after a crash or forced close:
//! a job object on Windows, a parent-death signal on Linux, and a kill list on every OS.
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub struct RunError {
    pub message: String,
    /// The program never ran, which says nothing about the file it was given.
    pub start_failed: bool,
}

static CHILDREN: Mutex<Vec<u32>> = Mutex::new(Vec::new());

pub fn init() {
    #[cfg(windows)]
    crate::win::init_job();
}

fn command(bin: &Path, args: &[String]) -> Command {
    let mut c = Command::new(bin);
    c.args(args).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(target_os = "linux")]
    unsafe {
        use std::os::unix::process::CommandExt;
        c.pre_exec(|| {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
            Ok(())
        });
    }
    c
}

pub fn spawn(bin: &Path, args: &[String], stdout: bool, stderr: bool) -> Result<Child, RunError> {
    let mut c = command(bin, args);
    c.stdout(if stdout { Stdio::piped() } else { Stdio::null() });
    c.stderr(if stderr { Stdio::piped() } else { Stdio::null() });
    let child = c.spawn().map_err(|e| RunError { message: e.to_string(), start_failed: true })?;
    #[cfg(windows)]
    crate::win::assign_to_job(&child);
    CHILDREN.lock().unwrap().push(child.id());
    Ok(child)
}

/// Forget a child that has been waited for.
pub fn done(child: &Child) {
    CHILDREN.lock().unwrap().retain(|&p| p != child.id());
}

pub fn kill(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
    done(child);
}

/// Stop every FFmpeg still running (the app is closing).
pub fn kill_all() {
    for pid in CHILDREN.lock().unwrap().drain(..) {
        #[cfg(unix)]
        unsafe_kill(pid);
        #[cfg(windows)]
        let _ = pid; // the job object closes them with the app
    }
}

#[cfg(unix)]
fn unsafe_kill(pid: u32) {
    let _ = Command::new("kill").arg("-9").arg(pid.to_string()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// Read a pipe to the end on its own thread.
pub fn drain<R: Read + Send + 'static>(r: Option<R>) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut r) = r {
            let _ = r.read_to_end(&mut buf);
        }
        buf
    })
}

/// Run a program to completion and return its standard output (UTF-8).
pub fn run(bin: &Path, args: &[String], timeout_ms: u64) -> Result<String, RunError> {
    let mut child = spawn(bin, args, true, true)?;
    let out = drain(child.stdout.take());
    let err = drain(child.stderr.take());
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(15)),
            _ => break None,
        }
    };
    if status.is_none() {
        let _ = child.kill();
        let _ = child.wait();
    }
    done(&child);
    let output = String::from_utf8_lossy(&out.join().unwrap_or_default()).to_string();
    let _ = err.join();
    match status {
        None => Err(RunError { message: "Timed out.".into(), start_failed: false }),
        Some(s) if !s.success() => Err(RunError { message: format!("Exited with code {}", s.code().unwrap_or(-1)), start_failed: false }),
        Some(_) => Ok(output),
    }
}

pub fn strings(args: &[&str]) -> Vec<String> {
    args.iter().map(|s| s.to_string()).collect()
}
