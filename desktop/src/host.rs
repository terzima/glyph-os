//! Runs the Node host behind a supervisor: this same binary started with `--supervise <data-dir>`.
//! The supervisor's stdin is a pipe held by the app. It closes however the app ends, crashes
//! included, so the host never outlives the window.
//! With the optional launch agent (`--agent <data-dir>`), launchd owns the host instead. The supervisor
//! then finds the data locked, passes on the agent's address and leaves that host running.
use std::{
    env,
    fs::{self, File, OpenOptions, TryLockError},
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    os::{
        fd::AsRawFd,
        unix::{
            fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
            process::CommandExt,
        },
    },
    path::{Path, PathBuf},
    process::{Child, ChildStdout, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::Url;

pub const SUPERVISE: &str = "--supervise";
pub const AGENT: &str = "--agent";
const LOG: &str = "desktop-host.log";
const LOCK: &str = "desktop-host.lock";
const READY: &str = "desktop-host.ready";
const START_LIMIT: Duration = Duration::from_secs(20);
// Leaves a starting agent time to publish its address, and stays below START_LIMIT.
const LOCK_LIMIT: Duration = Duration::from_secs(12);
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

    let lock = open_lock(data)?;
    let deadline = Instant::now() + LOCK_LIMIT;
    let mut seen = None;
    // A previous host may still be shutting down. Two hosts must never share one database.
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(TryLockError::Error(e)) => return Err(at("Cannot lock", data, e)),
            Err(TryLockError::WouldBlock) if Instant::now() > deadline => {
                return Err("Another copy of Glyph OS is already using this data.".into());
            }
            Err(TryLockError::WouldBlock) => {
                // Seen twice, so it is not a stale file that a starting host is about to remove.
                let line = ready_line(data);
                if line.is_some() && line == seen {
                    return attach(data, &lock, &line.unwrap(), &closed);
                }
                seen = line;
            }
        }
        if closed.recv_timeout(Duration::from_millis(100)) == Err(mpsc::RecvTimeoutError::Disconnected) {
            return Ok(());
        }
    }

    let mut host = host_command(data)?;
    let mut host = host.spawn().map_err(|e| format!("Cannot start {}: {e}", host.get_program().display()))?;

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

/// Body of the launch agent. Waits for the app's own host to quit, then becomes the Node host, so
/// launchd signals it directly and the lock lasts exactly as long as the host does.
pub fn agent(data: &Path) -> String {
    let run = || -> Result<io::Error, String> {
        let lock = open_lock(data)?;
        lock.lock().map_err(|e| at("Cannot lock", data, e))?;
        let mut host = host_command(data)?;
        // The host prints its token. Only the private ready file may carry it.
        host.env("GLYPH_READY_FILE", data.join(READY)).stdout(Stdio::null());
        // Keep the lock across exec. Node marks inherited descriptors close-on-exec for its own children.
        if unsafe { libc::fcntl(lock.as_raw_fd(), libc::F_SETFD, 0) } == -1 {
            return Err(at("Cannot keep the lock on", data, io::Error::last_os_error()));
        }
        Ok(host.exec())
    };
    run().map_or_else(|e| e, |e| format!("Cannot start Node: {e}"))
}

/// Reports the agent's host, then waits until the app quits or that host is gone.
fn attach(data: &Path, lock: &File, line: &str, closed: &mpsc::Receiver<()>) -> Result<(), String> {
    println!("{line}");
    while closed.recv_timeout(Duration::from_secs(1)) == Err(mpsc::RecvTimeoutError::Timeout) {
        if ready_line(data).as_deref() != Some(line) || lock.try_lock().is_ok() {
            break;
        }
    }
    Ok(())
}

/// The agent's address, if its file is a small regular file that only this user can read.
fn ready_line(data: &Path) -> Option<String> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(data.join(READY))
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
        return None;
    }
    let mut line = String::new();
    file.take(4096).read_to_string(&mut line).ok()?;
    let line = line.strip_suffix('\n')?;
    parse_address(line)?;
    Some(line.into())
}

fn at(what: &str, data: &Path, error: io::Error) -> String {
    format!("{what} {}: {error}", data.display())
}

fn open_lock(data: &Path) -> Result<File, String> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(data)
        .map_err(|e| at("Cannot create", data, e))?;
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(data.join(LOCK))
        .map_err(|e| at("Cannot write to", data, e))
}

/// Prepares the host. Call only while holding the lock.
fn host_command(data: &Path) -> Result<Command, String> {
    // An address left by an earlier agent must never be mistaken for this host's.
    match fs::remove_file(data.join(READY)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(at("Cannot clear the old address in", data, e)),
        _ => {}
    }
    let log = File::create(data.join(LOG)).map_err(|e| at("Cannot write to", data, e))?;
    let resources = resources()?;
    let mut host = Command::new(find_node()?);
    // Shell variables such as provider keys or NODE_OPTIONS stay out of the host.
    host.env_clear()
        .envs(env::vars_os().filter(|(key, _)| {
            let key = key.to_string_lossy();
            matches!(&*key, "HOME" | "USER" | "LANG" | "TMPDIR" | "PATH")
                || (key.starts_with("GLYPH_") && key != "GLYPH_READY_FILE")
        }))
        .current_dir(&resources)
        .arg("host/main.ts")
        .arg(data)
        .arg(resources.join("web"))
        .stdin(Stdio::null())
        .stderr(log);
    Ok(host)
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
