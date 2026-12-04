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

fn signed_ping() -> serde_json::Value {
    use base64::{
        engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
        Engine,
    };
    use ed25519_dalek::{pkcs8::EncodePublicKey, Signer, SigningKey};
    use sha2::{Digest, Sha256};
    let key = SigningKey::from_bytes(&[7; 32]);
    let der = key.verifying_key().to_public_key_der().unwrap();
    let digest = Sha256::digest(der.as_bytes());
    let node = format!("node_{}", URL_SAFE_NO_PAD.encode(&digest[..16]));
    let timestamp = pakka_gui_host_core::error::now_ms();
    let signature = key.sign(format!("pakka-ping-v1\n{node}\nboot\n{timestamp}").as_bytes());
    serde_json::json!({
        "kind":"pakka.node.ping","schema":1,"nodeId":node,"serverId":"boot","bootId":"boot",
        "timestamp":timestamp,"displayName":"test","protocol":{"pocketVersion":1,"pocketMin":1,
        "pocketMax":1,"webuiServiceApi":1,"extensionRpcApi":1,"uiApiSupported":[1,2]},
        "summary":{"personalMode":true,"extensionCount":0},
        "publicKey":STANDARD.encode(der.as_bytes()),
        "fingerprint":format!("ed25519-sha256:{digest:x}"),
        "signature":URL_SAFE_NO_PAD.encode(signature.to_bytes())
    })
}

#[tokio::test]
async fn failover_uses_only_authorized_signed_origins() {
    use pakka_gui_host_core::pairing::Pairing;
    let serve = |bodies: Vec<(serde_json::Value, bool)>| {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let ep = format!("http://{}", listener.local_addr().unwrap());
        let job = std::thread::spawn(move || {
            for (body, bearer) in bodies {
                let (mut socket, _) = listener.accept().unwrap();
                let headers: Vec<_> = BufReader::new(&socket)
                    .lines()
                    .map(Result::unwrap)
                    .take_while(|s| !s.is_empty())
                    .collect();
                assert_eq!(
                    headers
                        .iter()
                        .any(|h| h.starts_with("authorization: Bearer ")),
                    bearer
                );
                write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                    body.to_string().len()
                )
                .unwrap();
            }
        });
        (ep, job)
    };
    let p = signed_ping();
    let node = p["nodeId"].as_str().unwrap();
    let fp = p["fingerprint"].as_str().unwrap();
    let issued = serde_json::json!({"kind":"pakka.token.issued","nodeId":node,"fingerprint":fp,"sessionToken":"b".repeat(43),"expiresAt":u64::MAX});
    let mut first = vec![(p.clone(), false), (issued, false)];
    if cfg!(windows) {
        first.push((p.clone(), false));
    }
    let (a, ja) = serve(first);
    let mut invalid = p.clone();
    invalid["fingerprint"] = "wrong".into();
    let (b, jb) = serve(vec![
        (p.clone(), false),
        (p.clone(), false),
        (p.clone(), false),
        (p.clone(), false),
        ("ok".into(), true),
        (invalid, false),
    ]);
    let (proxy, jp) = serve(vec![(p.clone(), false)]);
    let dir = tempfile::tempdir().unwrap();
    let mut s = Sessions::open(dir.path().into()).unwrap();
    let pair = Pairing::parse(&format!(
        "pakka://pair?v=1&node={node}&fp={fp}&token={}&ep={a}&ep={b}",
        "t".repeat(32)
    ))
    .unwrap();
    s.exchange(pair, &a).await.unwrap();
    #[cfg(windows)]
    {
        drop(s);
        s = Sessions::open(dir.path().into()).unwrap();
        assert!(s.bindings.is_empty());
        s.ping(&a, Some(node)).await.unwrap();
        assert_eq!(s.bindings.get(node).map(|binding| &binding.0), Some(&a));
    }
    let pin = s.pins.get(node).unwrap();
    assert_eq!(pin.endpoints, [a.clone(), b.clone()]);
    assert_eq!(pin.approved_endpoints, [a.clone()]);
    assert!(s.pins.at_endpoint(&b).is_none());
    s.ping(&proxy, None).await.unwrap();
    assert_eq!(s.bindings[node].0, a);
    assert!(matches!(
        s.ping(&b, Some(node)).await,
        Err(pakka_gui_host_core::error::HostError::EndpointNotApproved)
    ));
    assert_eq!(s.bindings[node].0, a);
    s.approve_endpoint(node, &b).await.unwrap();
    s.ping(&b, Some(node)).await.unwrap();
    assert_eq!(s.bindings[node].0, b);
    s.relay(node, None)
        .await
        .unwrap()
        .0
        .asset("/asset")
        .await
        .unwrap();
    assert!(s.ping(&b, Some(node)).await.is_err());
    assert!(!s.bindings.contains_key(node));
    #[cfg(windows)]
    {
        drop(s);
        let reopened = Sessions::open(dir.path().into()).unwrap();
        assert!(!reopened.bindings.contains_key(node));
        assert!(reopened.vault.get_valid_token(node, 0).unwrap().is_none());
    }
    for j in [ja, jb, jp] {
        j.join().unwrap();
    }
}

#[tokio::test]
async fn mid_body_ping_drop_preserves_vault_for_approved_failover() {
    use pakka_gui_host_core::error::{now_ms, HostError};
    let p = signed_ping();
    let ping = serde_json::from_value(p.clone()).unwrap();
    let node = p["nodeId"].as_str().unwrap();
    let serve = |bodies: Vec<(String, usize, bool)>| {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let ep = format!("http://{}", listener.local_addr().unwrap());
        let job = std::thread::spawn(move || {
            for (body, length, bearer) in bodies {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                    .unwrap();
                let headers: Vec<_> = BufReader::new(&socket)
                    .lines()
                    .map(Result::unwrap)
                    .take_while(|s| !s.is_empty())
                    .collect();
                assert_eq!(
                    headers
                        .iter()
                        .any(|h| h == &format!("authorization: Bearer {}", "b".repeat(43))),
                    bearer
                );
                write!(socket, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {length}\r\n\r\n{body}").unwrap();
            }
        });
        (ep, job)
    };
    let body = p.to_string();
    let (a, ja) = serve(vec![("{\"kind\":".into(), body.len(), false)]);
    let (b, jb) = serve(vec![
        (body.clone(), body.len(), false),
        (body.clone(), body.len(), false),
        ("ok".into(), 2, true),
    ]);
    let dir = tempfile::tempdir().unwrap();
    let mut s = Sessions::open(dir.path().into()).unwrap();
    s.pins.observe(&ping, None, &a, now_ms()).unwrap();
    s.pins.observe(&ping, None, &b, now_ms()).unwrap();
    s.pins
        .set_approved(node, vec![a.clone(), b.clone()])
        .unwrap();
    s.bindings
        .insert(node.into(), (a.clone(), tokio::sync::watch::channel(()).0));
    s.vault
        .store_token(node, Secret::new("b".repeat(43)), u64::MAX)
        .unwrap();
    assert!(matches!(
        s.ping(&a, Some(node)).await,
        Err(HostError::Transport)
    ));
    assert!(s.vault.get_valid_token(node, now_ms()).unwrap().is_some());
    assert_eq!(s.bindings[node].0, a);
    s.ping(&b, Some(node)).await.unwrap();
    assert_eq!(s.bindings[node].0, b);
    assert_eq!(
        s.relay(node, None)
            .await
            .unwrap()
            .0
            .asset("/asset")
            .await
            .unwrap()
            .bytes,
        b"ok"
    );
    ja.join().unwrap();
    jb.join().unwrap();
}

#[test]
fn asset_command_forwards_bound_identity_after_signed_ping() {
    let ping = signed_ping();
    let node = ping["nodeId"].as_str().unwrap().to_owned();
    let expected_node = node.clone();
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
                    &format!("x-pakka-node: {expected_node}"),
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
        .insert(node.clone(), (endpoint, tokio::sync::watch::channel(()).0));
    sessions
        .vault
        .store_token(&node, Secret::new("X".repeat(43)), u64::MAX)
        .unwrap();
    let window = asset_window(sessions);
    assert_ipc_response(
        &window,
        asset_request(&window, &node),
        Ok(serde_json::json!({"status":200,"bytes":[111,107]})),
    );
    server.join().unwrap();
}
