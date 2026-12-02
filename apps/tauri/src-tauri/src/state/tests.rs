use super::Sessions;
use crate::Host;
use std::{io::ErrorKind, net::TcpListener};
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    test::{assert_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY},
    webview::InvokeRequest,
};

// Tauri links its Windows manifest into binaries. Link it into this test
// executable too so the mock runtime loads Common Controls v6.
#[cfg(all(windows, target_env = "msvc"))]
#[link(name = "resource", kind = "static", modifiers = "-bundle")]
extern "C" {}

#[test]
fn asset_command_rejects_caller_credentials_before_network() {
    // A bound session would ping this listener as its first relay operation.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let mut sessions = Sessions::open(dir.path().into()).unwrap();
    sessions.bindings.insert(
        "node".into(),
        (
            format!("http://{}", listener.local_addr().unwrap()),
            tokio::sync::watch::channel(()).0,
        ),
    );
    let app = mock_builder()
        .manage(Host {
            sessions: sessions.into(),
            captures: Default::default(),
            streams: Default::default(),
        })
        .invoke_handler(tauri::generate_handler![crate::gui_native_fetch_asset])
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    for header in ["Authorization", "Cookie"] {
        let mut request = InvokeRequest {
            cmd: "gui_native_fetch_asset".into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: window.url().unwrap(),
            body: InvokeBody::Json(serde_json::json!({"nodeId":"node", "path":"/asset"})),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        };
        request
            .headers
            .insert(header, "caller-value".parse().unwrap());
        assert_ipc_response(&window, request, Err("INVALID_INPUT"));
        assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    }
}
