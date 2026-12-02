use super::Sessions;
use crate::Host;
use pakka_gui_host_core::vault::{CredentialVault, Secret};
use std::{
    io::{BufRead, BufReader, ErrorKind, Write},
    net::TcpListener,
};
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
    let window = asset_window(sessions);
    for header in ["Authorization", "Cookie"] {
        let mut request = asset_request(&window, "node");
        request
            .headers
            .insert(header, "caller-value".parse().unwrap());
        assert_ipc_response(&window, request, Err("INVALID_INPUT"));
        assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    }
}

type Window = tauri::WebviewWindow<tauri::test::MockRuntime>;

fn asset_window(sessions: Sessions) -> Window {
    let app = mock_builder()
        .manage(Host {
            sessions: sessions.into(),
            captures: Default::default(),
            streams: Default::default(),
        })
        .invoke_handler(tauri::generate_handler![crate::gui_native_fetch_asset])
        .build(mock_context(noop_assets()))
        .unwrap();
    tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap()
}

fn asset_request(window: &Window, node: &str) -> InvokeRequest {
    InvokeRequest {
        cmd: "gui_native_fetch_asset".into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: window.url().unwrap(),
        body: InvokeBody::Json(serde_json::json!({
            "nodeId": node, "path": "/pakka-webui/ext-assets/book/index.js",
            "identity": {"personId":"reader", "serverId":"boot"}
        })),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.into(),
    }
}

#[test]
fn asset_command_forwards_bound_identity_after_signed_ping() {
    const NODE: &str = "node_n9lt18BQxAJWTJBdRBT1EA";
    // Public signed ping fixture. The key used to sign it is not needed by the test.
    let ping = serde_json::json!({
        "kind":"pakka.node.ping","schema":1,"nodeId":NODE,"serverId":"boot","bootId":"boot",
        "timestamp":1,"displayName":"test","protocol":{"pocketVersion":1,"pocketMin":1,
        "pocketMax":1,"webuiServiceApi":1,"extensionRpcApi":1,"uiApiSupported":[1,2]},
        "summary":{"personalMode":true,"extensionCount":0},
        "publicKey":"MCowBQYDK2VwAyEAffGIMIn6NxSIgNZa/GQCihABGSuBtK0+ihiBxoEBdCE=",
        "fingerprint":"ed25519-sha256:9fd96dd7c050c402564c905d4414f510a291d124c5e4eb8dbc75af4dea44e0c8",
        "signature":"mcWOvQssNicSQO6q8OEREqpduLdDnDuuOXBhYsZoMjXWhBbzQH_QPYO5We7pOl-B5cDil3Equfz00f9QxMlnDw"
    });
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        for (index, body) in [ping.to_string(), "ok".into()].into_iter().enumerate() {
            let (mut socket, _) = listener.accept().unwrap();
            let lines: Vec<_> = BufReader::new(&socket)
                .lines()
                .map(Result::unwrap)
                .take_while(|s| !s.is_empty())
                .collect();
            if index == 1 {
                assert_eq!(
                    lines[0],
                    "GET /pakka-webui/ext-assets/book/index.js HTTP/1.1"
                );
                for header in [
                    "x-pakka-person: reader",
                    "x-pakka-server: boot",
                    &format!("x-pakka-node: {NODE}"),
                ] {
                    assert!(lines.iter().any(|line| line == header));
                }
            }
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    let dir = tempfile::tempdir().unwrap();
    let mut sessions = Sessions::open(dir.path().into()).unwrap();
    sessions
        .bindings
        .insert(NODE.into(), (endpoint, tokio::sync::watch::channel(()).0));
    sessions
        .vault
        .store_token(NODE, Secret::new("X".repeat(43)), u64::MAX)
        .unwrap();
    let window = asset_window(sessions);
    assert_ipc_response(
        &window,
        asset_request(&window, NODE),
        Ok(serde_json::json!({"status":200,"bytes":[111,107]})),
    );
    server.join().unwrap();
}
