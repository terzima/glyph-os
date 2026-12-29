mod download;
mod host;

use std::{
    env,
    hash::{DefaultHasher, Hash, Hasher},
    path::PathBuf,
    process::Child,
    sync::Mutex,
    thread,
};
use tauri::{
    webview::{Color, NewWindowResponse},
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

/// `None` once the app is quitting or the host never started.
struct Host(Mutex<Option<Child>>);

fn main() {
    let mut args = env::args_os().skip(1);
    let mode = args.next();
    if mode.as_ref().is_some_and(|arg| arg == host::AGENT) {
        let error = args.next().map_or("Missing data directory.".into(), |data| host::agent(&PathBuf::from(data)));
        eprintln!("{error}");
        std::process::exit(1);
    }
    if mode.is_some_and(|arg| arg == host::SUPERVISE) {
        if let Some(data) = args.next() {
            host::supervise(&PathBuf::from(data));
        }
        return;
    }

    tauri::Builder::default()
        .manage(Host(Mutex::new(None)))
        .setup(|app| {
            let app = app.handle().clone();
            thread::spawn(move || {
                if let Err(error) = start(&app) {
                    show_error(&app, &error);
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing hides the window, so its draft and caret are intact when it comes back.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to start Tauri")
        .run(|app, event| match event {
            RunEvent::Reopen { has_visible_windows: false, .. } => {
                for window in app.webview_windows().values() {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            RunEvent::Exit => {
                let child = app.state::<Host>().0.lock().unwrap().take();
                if let Some(child) = child {
                    host::stop(child);
                }
            }
            _ => {}
        });
}

fn start(app: &AppHandle) -> Result<(), String> {
    let test_data = env::var_os("GLYPH_TEST_DATA").map(PathBuf::from);
    let data = match &test_data {
        Some(path) if path.is_absolute() => path.clone(),
        Some(_) => return Err("GLYPH_TEST_DATA must be an absolute path.".into()),
        None => app.path().app_data_dir().map_err(|e| e.to_string())?,
    };

    // Let macOS finish asking for removable-drive access before the host startup deadline starts.
    let database = data.join("glyph.sqlite");
    if database.is_symlink() {
        std::fs::File::open(&database).map_err(|error| {
            format!("Cannot open the linked Glyph OS database. Reconnect the drive and allow Glyph OS to access removable volumes, then quit and reopen the app.\n\n{error}")
        })?;
    }

    let mut child = host::spawn(&data).map_err(|e| format!("Cannot start the host: {e}"))?;
    let stdout = child.stdout.take().expect("stdout is piped");
    *app.state::<Host>().0.lock().unwrap() = Some(child);
    let (url, alive) = host::wait_ready(stdout, &data)?;

    let origin = url.origin();
    let mut window = window(app, "main", WebviewUrl::External(url))
        .on_download(download::allow)
        .inner_size(1280.0, 820.0)
        .min_inner_size(360.0, 480.0)
        .on_navigation(move |target| target.origin() == origin);
    if let Some(path) = test_data {
        // Test runs must not share browser storage with the real app.
        let mut hasher = DefaultHasher::new();
        path.hash(&mut hasher);
        let mut id = *b"glyphtst\0\0\0\0\0\0\0\0";
        id[8..].copy_from_slice(&hasher.finish().to_be_bytes());
        window = window.profile_identifier(id);
    }
    window.build().map_err(|e| e.to_string())?;

    let _ = alive.recv();
    if app.state::<Host>().0.lock().unwrap().is_some() {
        return Err(format!("The host stopped unexpectedly.\n\n{}", host::log_tail(&data)));
    }
    Ok(())
}

fn show_error(app: &AppHandle, error: &str) {
    let script = format!("window.__GLYPH_ERROR__ = {}", serde_json::Value::from(error));
    let _ = window(app, "error", WebviewUrl::default())
        .inner_size(560.0, 360.0)
        .on_navigation(|target| target.scheme() == "tauri")
        .initialization_script(script)
        .build();
}

fn window<'a>(app: &'a AppHandle, label: &str, url: WebviewUrl) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, url)
        .disable_drag_drop_handler()
        .title("Glyph OS")
        .center()
        .background_color(Color(11, 16, 34, 255))
        .on_new_window(|_, _| NewWindowResponse::Deny)
}
