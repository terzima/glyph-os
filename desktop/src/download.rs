use tauri::{webview::DownloadEvent, Webview};

pub fn allow(view: Webview, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { url, .. } => {
            view.url().is_ok_and(|page| page.origin() == url.origin())
                && url.path().starts_with("/play/")
                && url.query() == Some("download=1")
        }
        _ => true,
    }
}
