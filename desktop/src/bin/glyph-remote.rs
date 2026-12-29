//! Glyph Remote: shows the Glyph host of another Mac over its private Tailscale address.
//! Contains no host code and never opens a workspace on this Mac.
//! Pairing happens here, not in the page: the host only remembers clients that send no Origin.
#[path = "../download.rs"]
mod download;
use serde_json::{json, Value};
use std::{
    io::Write,
    process::{Command, Stdio},
    thread,
};
use tauri::{
    webview::{Color, NewWindowResponse},
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

/// Built only by smoke-remote.mjs. Allows a loopback host and keeps test access apart from real access.
const SMOKE: bool = cfg!(feature = "smoke");
const SERVICE: &str = if SMOKE { "local.glyph.remote.smoke" } else { "local.glyph.remote" };
const ACCOUNT: &str = "host";
const UNREACHABLE: &str = "Can’t reach Glyph. Check that the other Mac is awake with Glyph running, and that Tailscale is connected on both Macs.";

struct Access {
    origin: String,
    token: String,
}

fn main() {
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = SERVICE.into();
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![connect])
        .setup(|app| Ok(show_connect(app.handle())?))
        .on_window_event(|window, event| {
            // Closing hides the window, so unsent text is intact when it comes back.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(context)
        .expect("failed to start Tauri")
        .run(|app, event| {
            if let RunEvent::Reopen { has_visible_windows: false, .. } = event {
                for window in app.webview_windows().values() {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        });
}

/// Without a link, uses the saved access. False means this Mac is not paired yet.
#[tauri::command(async)]
fn connect(window: WebviewWindow, link: Option<String>) -> Result<bool, String> {
    if window.label() != "connect" {
        return Err("Not allowed.".into());
    }
    let access = match link {
        Some(link) => {
            let (origin, code) = parse_link(&link)
                .ok_or("Paste the full pairing link from the other Mac. It starts with https:// and includes .ts.net:9443.")?;
            let access = pair(origin, &code)?;
            // The code is already spent, so a Keychain failure must not lose this session.
            if let Err(error) = save(&access) {
                eprintln!("Keychain: {error}");
            }
            access
        }
        None => {
            let Some(access) = load()? else { return Ok(false) };
            match request(&access.origin, "/api/state", Some(&access.token), None) {
                Some((200, _)) => access,
                Some((401, _)) => return Err("Pairing ended. Create a new link on the other Mac.".into()),
                _ => return Err(UNREACHABLE.into()),
            }
        }
    };
    let app = window.app_handle();
    show_host(app, access).map_err(|e| e.to_string())?;
    window.destroy().map_err(|e| e.to_string())?;
    Ok(true)
}

fn show_host(app: &AppHandle, access: Access) -> tauri::Result<()> {
    let url: Url = access.origin.parse().expect("the origin was validated");
    let allowed = url.origin();
    // Pair.web.tsx reads this key. Session storage stays in memory and ends with the window.
    let script = format!(
        "if (window === top && location.origin === {}) {{ window.__GLYPH_REMOTE__ = true; try {{ sessionStorage.setItem('glyph.pair.token', {}) }} catch {{}} }}",
        json!(access.origin), json!(access.token),
    );
    let handle = app.clone();
    window(app, "main", WebviewUrl::External(url))
        .on_download(download::allow)
        .inner_size(1280.0, 820.0)
        .min_inner_size(360.0, 480.0)
        .initialization_script(script)
        .on_navigation(move |target| {
            if target.as_str() == "glyph-remote:forget" {
                let app = handle.clone();
                thread::spawn(move || forget(&app));
            }
            target.origin() == allowed
        })
        .build()?;
    Ok(())
}

/// Ends this Mac's access on the host if it answers, and always on this Mac.
fn forget(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    if let Ok(Some(access)) = load() {
        request(&access.origin, "/api/disconnect", Some(&access.token), Some("{}"));
    }
    if let Err(error) = keychain::delete_generic_password(SERVICE, ACCOUNT) {
        eprintln!("Keychain: {error}");
    }
    if show_connect(app).is_ok() {
        let _ = window.destroy();
    }
}

fn show_connect(app: &AppHandle) -> tauri::Result<()> {
    let page = window(app, "connect", WebviewUrl::App("connect.html".into()))
        .inner_size(520.0, 420.0)
        .on_navigation(|target| target.scheme() == "tauri");
    #[cfg(feature = "smoke")]
    let page = page.initialization_script(format!(
        "window.__SMOKE_LINK__ = {}",
        json!(std::env::var("GLYPH_SMOKE_LINK").ok()),
    ));
    page.build()?;
    Ok(())
}

fn window<'a>(app: &'a AppHandle, label: &str, url: WebviewUrl) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let window = WebviewWindowBuilder::new(app, label, url)
        .disable_drag_drop_handler()
        .title("Glyph Remote")
        .center()
        .background_color(Color(11, 16, 34, 255))
        .on_new_window(|_, _| NewWindowResponse::Deny);
    if SMOKE { window.incognito(true) } else { window }
}

fn is_secret(text: &str) -> bool {
    text.len() == 43 && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Same rule as isTailnetOrigin in client/pairing.ts.
fn is_host(origin: &str) -> bool {
    if SMOKE && origin.strip_prefix("http://127.0.0.1:").is_some_and(|port| port.parse::<u16>().is_ok()) {
        return true;
    }
    let Some(name) = origin.strip_prefix("https://").and_then(|rest| rest.strip_suffix(".ts.net:9443")) else { return false };
    let label = |part: &str| {
        !part.is_empty() && !part.starts_with('-') && !part.ends_with('-')
            && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    name.split('.').count() == 2 && name.split('.').all(label)
}

fn parse_link(link: &str) -> Option<(String, String)> {
    let (origin, code) = link.trim().split_once("/#pair=")?;
    let origin = origin.to_ascii_lowercase();
    (is_host(&origin) && is_secret(code)).then(|| (origin, code.into()))
}

fn pair(origin: String, code: &str) -> Result<Access, String> {
    let body = json!({ "code": code, "device": "MacBook" }).to_string();
    match request(&origin, "/api/pair", None, Some(&body)) {
        Some((200, reply)) => {
            let reply: Value = serde_json::from_str(&reply).unwrap_or_default();
            match reply["token"].as_str() {
                Some(token) if is_secret(token) => Ok(Access { origin, token: token.into() }),
                _ => Err("Glyph didn’t finish connecting. Create a new link on the other Mac.".into()),
            }
        }
        Some((401, _)) => Err("That link was already used or has expired. Create a new one on the other Mac.".into()),
        _ => Err(UNREACHABLE.into()),
    }
}

/// Status and body, or None without an answer. Uses the system curl for TLS. Secrets travel through
/// its stdin, because other processes can read arguments. Redirects are not followed.
fn request(origin: &str, path: &str, token: Option<&str>, body: Option<&str>) -> Option<(u16, String)> {
    let mut config = format!("url = {}\n", json!(format!("{origin}{path}")));
    if let Some(token) = token {
        config += &format!("header = \"Authorization: Bearer {token}\"\n");
    }
    if let Some(body) = body {
        config += &format!("header = \"Content-Type: application/json\"\ndata-raw = {}\n", json!(body));
    }
    let mut curl = Command::new("/usr/bin/curl")
        .args(["-q", "--silent", "--max-time", "10", "--noproxy", "*", "--proto", if SMOKE { "=http" } else { "=https" }])
        .args(["--write-out", "\n%{http_code}", "--config", "-"])
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    curl.stdin.take()?.write_all(config.as_bytes()).ok()?;
    let output = curl.wait_with_output().ok()?;
    if !output.status.success() {
        return None;
    }
    let output = String::from_utf8(output.stdout).ok()?;
    let (body, status) = output.rsplit_once('\n')?;
    Some((status.parse().ok()?, body.into()))
}

use security_framework::passwords as keychain;
const NOT_FOUND: i32 = -25300;

fn save(access: &Access) -> Result<(), String> {
    let value = json!({ "origin": access.origin, "token": access.token }).to_string();
    keychain::set_generic_password(SERVICE, ACCOUNT, value.as_bytes()).map_err(|e| e.to_string())
}

fn load() -> Result<Option<Access>, String> {
    let value = match keychain::get_generic_password(SERVICE, ACCOUNT) {
        Ok(value) => value,
        Err(error) if error.code() == NOT_FOUND => return Ok(None),
        Err(_) => return Err("Can’t read the saved pairing from your Keychain. Unlock it and try again, or paste a new link.".into()),
    };
    let value: Value = serde_json::from_slice(&value).unwrap_or_default();
    Ok(match (value["origin"].as_str(), value["token"].as_str()) {
        (Some(origin), Some(token)) if is_host(origin) && is_secret(token) => Some(Access { origin: origin.into(), token: token.into() }),
        _ => None,
    })
}

#[cfg(all(test, not(feature = "smoke")))]
mod tests {
    use super::parse_link;

    #[test]
    fn accepts_only_a_pairing_link_for_a_tailnet_host() {
        let code = "a".repeat(43);
        let ok = parse_link(&format!(" https://Mini.tail-1.ts.net:9443/#pair={code}\n"));
        assert_eq!(ok, Some(("https://mini.tail-1.ts.net:9443".into(), code.clone())));
        for bad in [
            format!("http://mini.tail.ts.net:9443/#pair={code}"),
            format!("https://mini.tail.ts.net/#pair={code}"),
            format!("https://ts.net:9443/#pair={code}"),
            format!("https://a.mini.tail.ts.net:9443/#pair={code}"),
            format!("https://mini.tail.ts.net.example.com:9443/#pair={code}"),
            format!("https://example.com/x.tail.ts.net:9443/#pair={code}"),
            format!("https://user@mini.tail.ts.net:9443/#pair={code}"),
            format!("https://mini.tail.ts.net:9443/?x#pair={code}"),
            format!("https://mini.tail.ts.net:9443/#pair={code}a"),
            format!("https://mini.tail.ts.net:9443/#token={code}"),
            format!("http://127.0.0.1:4100/#pair={code}"),
        ] {
            assert!(parse_link(&bad).is_none(), "{bad}");
        }
    }
}
