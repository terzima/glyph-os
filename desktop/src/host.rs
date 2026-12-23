//! Runs the Node host behind a supervisor: this same binary started with `--supervise <data-dir>`.
//! The supervisor's stdin is a pipe held by the app. It closes however the app ends, crashes
//! included, so the host never outlives the window.
use std::{
    env,
    fs::{self, File, OpenOptions, TryLockError},
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    os::unix::{fs::DirBuilderExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, ChildStdout, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::Url;

pub const SUPERVISE: &str = "--supervise";
const LOG: &str = "desktop-host.log";
const LOCK: &str = "desktop-host.lock";
const START_LIMIT: Duration = Duration::from_secs(20);
const LOCK_LIMIT: Duration = Duration::from_secs(6);
const STOP_GRACE: Duration = Duration::from_secs(3);

pub fn spawn(data: &Path) -> io::Result<Child> {
    Command::new(env::current_exe()?)
        .arg(SUPERVISE)
        .arg(data)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .process_group(0)
        .spawn()
}

/// Waits for the host address. The returned receiver disconnects when the host exits.
pub fn wait_ready(stdout: ChildStdout, data: &Path) -> Result<(Url, mpsc::Receiver<()>), String> {
    let (line_tx, line_rx) = mpsc::channel();
    let (alive_tx, alive_rx) = mpsc::channel::<()>();
    thread::spawn(move || {
        let _alive = alive_tx;
        let mut out = BufReader::new(stdout);
        let mut line = String::new();
        let _ = out.by_ref().take(4096).read_line(&mut line);
        let _ = line_tx.send(line);
        // Keep draining so a chatty host cannot block on a full pipe.
        let _ = io::copy(&mut out, &mut io::sink());
    });
    let line = line_rx
        .recv_timeout(START_LIMIT)
        .map_err(|_| format!("The host did not start within {} seconds.", START_LIMIT.as_secs()))?;
    let line = line.trim();
    if line.is_empty() {
        return Err(format!("The host stopped while starting.\n\n{}", log_tail(data)));
    }
    if let Some(error) = line.strip_prefix("error: ") {
        return Err(error.into());
    }
    // The line may hold a token, so never echo it.
    let url = parse_address(line).ok_or("The host reported an unexpected address.")?;
    Ok((url, alive_rx))
}

fn parse_address(line: &str) -> Option<Url> {
    let url = Url::parse(line).ok()?;
    let token = url.fragment()?.strip_prefix("token=")?;
    let safe = |c: char| c.is_ascii_alphanumeric() || "-_.~".contains(c);
    (line.starts_with("http://127.0.0.1:")
        && url.host_str() == Some("127.0.0.1")
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_some()
        && url.path() == "/"
        && url.query().is_none()
        && !token.is_empty()
        && token.chars().all(safe))
    .then_some(url)
}

pub fn log_tail(data: &Path) -> String {
    let read = || -> io::Result<String> {
        let mut file = File::open(data.join(LOG))?;
        let len = file.metadata()?.len();
        file.seek(SeekFrom::Start(len.saturating_sub(2000)))?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        Ok(String::from_utf8_lossy(&bytes).trim().to_owned())
    };
    read().unwrap_or_default()
}

pub fn stop(mut child: Child) {
    drop(child.stdin.take());
    let deadline = Instant::now() + STOP_GRACE + Duration::from_secs(1);
    while Instant::now() < deadline {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    unsafe { libc::killpg(child.id() as i32, libc::SIGKILL) };
    let _ = child.wait();
}

/// Body of the supervisor process. Failures go to stdout as one `error: ` line for `wait_ready`.
pub fn supervise(data: &Path) {
    if let Err(error) = run(data) {
        println!("error: {error}");
    }
}

fn run(data: &Path) -> Result<(), String> {
    // Subscribe to app exit first, so quitting also ends the wait for the lock.
    let (closed_tx, closed) = mpsc::channel::<()>();
    thread::spawn(move || {
        let _closed = closed_tx;
        let _ = io::copy(&mut io::stdin(), &mut io::sink());
    });

    let context = |what: &str, e: io::Error| format!("{what} {}: {e}", data.display());
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(data)
        .map_err(|e| context("Cannot create", e))?;
    let lock = OpenOptions::new()
        .create(true)
        .append(true)
        .open(data.join(LOCK))
        .map_err(|e| context("Cannot write to", e))?;
    let deadline = Instant::now() + LOCK_LIMIT;
    // A previous host may still be shutting down. Two hosts must never share one database.
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(TryLockError::Error(e)) => return Err(context("Cannot lock", e)),
            Err(TryLockError::WouldBlock) if Instant::now() > deadline => {
                return Err("Another copy of Glyph OS is already using this data.".into());
            }
            Err(TryLockError::WouldBlock) => {}
        }
        if closed.recv_timeout(Duration::from_millis(100)) == Err(mpsc::RecvTimeoutError::Disconnected) {
            return Ok(());
        }
    }

    let log = File::create(data.join(LOG)).map_err(|e| context("Cannot write to", e))?;
    let node = find_node()?;
    let resources = resources()?;
    let mut host = Command::new(&node);
    // Shell variables such as provider keys or NODE_OPTIONS stay out of the host.
    host.env_clear()
        .envs(env::vars_os().filter(|(key, _)| {
            let key = key.to_string_lossy();
            matches!(&*key, "HOME" | "USER" | "LANG" | "TMPDIR" | "PATH") || key.starts_with("GLYPH_")
        }))
        .current_dir(&resources)
        .arg("host/main.ts")
        .arg(data)
        .arg(resources.join("web"))
        .stdin(Stdio::null())
        .stderr(log);
    let mut host = host.spawn().map_err(|e| format!("Cannot start {}: {e}", node.display()))?;

    let pid = host.id() as i32;
    thread::spawn(move || {
        let _ = closed.recv();
        unsafe { libc::kill(pid, libc::SIGTERM) };
        thread::sleep(STOP_GRACE);
        unsafe { libc::kill(pid, libc::SIGKILL) };
    });
    let _ = host.wait();
    // Take any processes the host left behind. This ends the supervisor too.
    unsafe {
        if libc::getpgrp() == libc::getpid() {
            libc::kill(0, libc::SIGKILL);
        }
    }
    Ok(())
}

fn find_node() -> Result<PathBuf, String> {
    // Finder launches apps without the shell PATH.
    let configured = env::var_os("GLYPH_NODE").map(PathBuf::from);
    let known = ["/opt/homebrew/bin/node", "/usr/local/bin/node"].map(PathBuf::from);
    configured
        .into_iter()
        .chain(known)
        .find(|path| path.is_file())
        .ok_or_else(|| "Node 26 is required. Expected it at /opt/homebrew/bin/node.".into())
}

fn resources() -> Result<PathBuf, String> {
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().and_then(Path::parent).map(|contents| contents.join("Resources"));
    dir.filter(|dir| dir.join("host/main.ts").is_file())
        .ok_or_else(|| "The app is incomplete. Rebuild it with desktop/build.sh.".into())
}

#[cfg(test)]
mod tests {
    use super::parse_address;

    #[test]
    fn accepts_only_a_tokenized_loopback_address() {
        assert!(parse_address("http://127.0.0.1:4100/#token=aZ0-_").is_some());
        for bad in [
            "http://127.0.0.1:4100/",
            "http://127.0.0.1:4100/#token=",
            "http://127.0.0.1:4100/#token=a%20b",
            "http://127.0.0.1/#token=a",
            "https://127.0.0.1:4100/#token=a",
            "http://127.0.0.1:4100@example.com:80/#token=a",
            "http://example.com:4100/#token=a",
            "listening on 4100",
        ] {
            assert!(parse_address(bad).is_none(), "{bad}");
        }
    }
}
