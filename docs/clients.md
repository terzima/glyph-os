# Installed client trials

23 December 2026. Disposable prototypes with synthetic data. The [current proposal](architecture.md) replaces the browser-only recommendation. Product code and native acceptance remain pending.

## What changed our decision

- [Paseo's author](https://github.com/getpaseo/paseo/blob/a104cda3a9c2cc3885dcc842a060137929333e52/packages/website/posts/i-was-wrong-about-electron.md) switched to Electron after Linux rendering issues, desktop notification handling and Node packaging work. Our independent host removes the need to ship a daemon in every client. [Paseo](https://github.com/getpaseo/paseo/blob/a104cda3a9c2cc3885dcc842a060137929333e52/docs/architecture.md) shares Expo UI across mobile and desktop.
- [T3's client parity guide](https://github.com/pingdotgg/t3code/blob/9f25a242a26098cc7a69a983939773242b1d06ce/docs/internals/18_client-parity.md) documents drift across clients. Its [Nitro trial](https://github.com/pingdotgg/t3code/blob/9f25a242a26098cc7a69a983939773242b1d06ce/apps/mobile-nitro/README.md) reused the shared runtime during a UI port. Keep business decisions independent of the renderer.
- Both Mac shells handled parallel chat, reconnect, editing and timed comments in scripted tests. Electron needed correct length headers for custom video seeking and an explicit storage flush to survive immediate kills. Tauri unexpectedly acquired focus. Verify host-served ranges and durable writes in either shell. No measured speed winner.
- Expo and Svelte with Capacitor generated mobile projects. Tauri mobile setup stopped at missing prerequisites. Browser checks used simulated speech. No native app was run. The Tauri initializer made unplanned Homebrew changes. Do not repeat on a shared host.
- A shared Expo composer ran beside desktop-only CodeMirror and video in Chrome. Both native bundles excluded CodeMirror. Keyboard shortcuts and composition needed web handling. All three browser variants lost edits when the pane disappeared despite passing their nine assertions. Make edit recovery an explicit assertion when adding the editor.
- In a loopback SQLite probe, retrying after a lost acknowledgement and graceful restart produced one record with the same request ID and two with a new ID. Resuming an older client recovered all 100 distinct notes. This does not establish crash safety or external provider idempotency.

## Remaining evidence in order

1. Exercise the shared Inbox in the installed Mac shell during F01. Test shortcuts, focus, resize, host interruption and reconnect. Cover cold notification routing when notifications ship.
2. On an actual iPhone check extended editable dictation, incoming share, interruption and draft recovery. Check iPad keyboard and rotation and Android separately. Retain Capacitor as an alternative if native UI sharing proves costly.
3. Before promising public compatibility, run an unchanged independently authored workspace and picker against a redesigned shell. Preserve the records through removal and reinstall. The [earlier modularity trial](experiments.md) used trusted views and existing commands only.
