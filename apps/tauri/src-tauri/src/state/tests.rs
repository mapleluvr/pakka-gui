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

fn signed_ping_with_seed(seed: u8) -> serde_json::Value {
    use base64::{
        engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
        Engine,
    };
    use ed25519_dalek::{pkcs8::EncodePublicKey, Signer, SigningKey};
    use sha2::{Digest, Sha256};
    let key = SigningKey::from_bytes(&[seed; 32]);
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

async fn read_http_head(stream: &mut tokio::net::TcpStream) -> (String, Vec<String>) {
    use tokio::io::AsyncReadExt;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        let n = stream.read(&mut chunk).await.unwrap();
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..pos]);
            let mut lines = head.lines().map(str::to_owned);
            let request_line = lines.next().unwrap_or_default();
            let headers: Vec<String> = lines.collect();
            let content_len = headers
                .iter()
                .find_map(|h| {
                    let (k, v) = h.split_once(':')?;
                    k.eq_ignore_ascii_case("content-length")
                        .then(|| v.trim().parse::<usize>().ok())
                        .flatten()
                })
                .unwrap_or(0);
            let mut body_read = buf.len() - (pos + 4);
            while body_read < content_len {
                let m = stream.read(&mut chunk).await.unwrap();
                if m == 0 {
                    break;
                }
                body_read += m;
            }
            return (request_line, headers);
        }
    }
    (String::new(), Vec::new())
}

async fn write_http_response(stream: &mut tokio::net::TcpStream, content_type: &str, body: &str) {
    use tokio::io::AsyncWriteExt;
    let resp = format!(
        "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(resp.as_bytes()).await.unwrap();
    let _ = stream.shutdown().await;
}

#[tokio::test]
async fn stale_rpc_asset_and_stream_cannot_borrow_repaired_token() {
    use pakka_gui_host_core::{error::HostError, pairing::Pairing};
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use tokio::sync::{Mutex as AsyncMutex, Notify};

    let ping = signed_ping_with_seed(11);
    let node = ping["nodeId"].as_str().unwrap().to_owned();
    let fp = ping["fingerprint"].as_str().unwrap().to_owned();
    let old_token = "O".repeat(43);
    let new_token = "N".repeat(43);

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ep = format!("http://{}", listener.local_addr().unwrap());

    let hold_pings = Arc::new(AtomicBool::new(false));
    let parked_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let all_parked = Arc::new(Notify::new());
    let release_pings = Arc::new(Notify::new());
    let issued_token = Arc::new(parking_lot::Mutex::new(old_token.clone()));
    let recorded = Arc::new(parking_lot::Mutex::new(
        Vec::<(String, Option<String>)>::new(),
    ));

    let server = {
        let ping_body = ping.to_string();
        let node = node.clone();
        let fp = fp.clone();
        let hold_pings = hold_pings.clone();
        let parked_count = parked_count.clone();
        let all_parked = all_parked.clone();
        let release_pings = release_pings.clone();
        let issued_token = issued_token.clone();
        let recorded = recorded.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let ping_body = ping_body.clone();
                let node = node.clone();
                let fp = fp.clone();
                let hold_pings = hold_pings.clone();
                let parked_count = parked_count.clone();
                let all_parked = all_parked.clone();
                let release_pings = release_pings.clone();
                let issued_token = issued_token.clone();
                let recorded = recorded.clone();
                tokio::spawn(async move {
                    let (req_line, headers) = read_http_head(&mut stream).await;
                    let auth = headers.iter().find_map(|h| {
                        let (k, v) = h.split_once(':')?;
                        k.eq_ignore_ascii_case("authorization")
                            .then(|| v.trim().to_owned())
                    });
                    recorded.lock().push((req_line.clone(), auth));
                    if req_line.starts_with("GET /pakka-webui/ping ") {
                        if hold_pings.load(Ordering::SeqCst) {
                            let n = parked_count.fetch_add(1, Ordering::SeqCst) + 1;
                            if n == 3 {
                                all_parked.notify_one();
                            }
                            release_pings.notified().await;
                        }
                        write_http_response(&mut stream, "application/json", &ping_body).await;
                    } else if req_line.starts_with("POST /pakka-webui/token-exchange ") {
                        let tok = issued_token.lock().clone();
                        let body = serde_json::json!({
                            "kind": "pakka.token.issued",
                            "nodeId": node,
                            "fingerprint": fp,
                            "sessionToken": tok,
                            "expiresAt": u64::MAX
                        })
                        .to_string();
                        write_http_response(&mut stream, "application/json", &body).await;
                    } else if req_line.starts_with("GET /pakka-webui/events ") {
                        write_http_response(&mut stream, "text/event-stream", "data: ok\n\n").await;
                    } else {
                        write_http_response(&mut stream, "application/json", "{\"ok\":true}").await;
                    }
                });
            }
        })
    };

    let dir = tempfile::tempdir().unwrap();
    let sessions = Arc::new(AsyncMutex::new(Sessions::open(dir.path().into()).unwrap()));
    let pair = |tok: &str| {
        Pairing::parse(&format!(
            "pakka://pair?v=1&node={node}&fp={fp}&token={tok}&ep={ep}"
        ))
        .unwrap()
    };

    // Initial login with OLD token.
    sessions
        .lock()
        .await
        .exchange(pair(&"a".repeat(32)), &ep)
        .await
        .unwrap();

    // Hold the next 3 pings (one each for RPC, asset, and stream).
    hold_pings.store(true, Ordering::SeqCst);
    let rpc_task = {
        let s = sessions.clone();
        let id = node.clone();
        tokio::spawn(async move {
            let (relay, _) = Sessions::relay_shared(&s, &id, None).await?;
            relay
                .request("POST", "/pakka-webui/rpc", Some("{}".into()))
                .await
                .map(|_| ())
        })
    };
    let asset_task = {
        let s = sessions.clone();
        let id = node.clone();
        tokio::spawn(async move {
            let (relay, _) = Sessions::relay_shared(&s, &id, None).await?;
            relay
                .asset("/pakka-webui/ext-assets/book/index.js")
                .await
                .map(|_| ())
        })
    };
    let stream_task = {
        let s = sessions.clone();
        let id = node.clone();
        tokio::spawn(async move {
            let (relay, _) = Sessions::relay_shared(&s, &id, None).await?;
            relay.stream("/pakka-webui/events", |_| Ok(())).await
        })
    };

    all_parked.notified().await;
    // Allow subsequent pings (for re-pairing) to complete immediately, while the 3 parked pings stay blocked.
    hold_pings.store(false, Ordering::SeqCst);

    // Revoke and re-pair with NEW token while the 3 old requests are suspended in ping.
    *issued_token.lock() = new_token.clone();
    {
        let mut guard = sessions.lock().await;
        guard.revoke(&node).unwrap();
        guard.exchange(pair(&"b".repeat(32)), &ep).await.unwrap();
    }

    // Release the 3 stale pings.
    release_pings.notify_waiters();

    assert_eq!(rpc_task.await.unwrap(), Err(HostError::Unauthenticated));
    assert_eq!(asset_task.await.unwrap(), Err(HostError::Unauthenticated));
    assert_eq!(stream_task.await.unwrap(), Err(HostError::Unauthenticated));

    // Confirm receiver never observed any RPC, asset, or stream request with either token.
    {
        let log = recorded.lock();
        assert!(
            log.iter().all(|(line, auth)| {
                !line.starts_with("POST /pakka-webui/rpc")
                    && !line.starts_with("GET /pakka-webui/ext-assets")
                    && !line.starts_with("GET /pakka-webui/events")
                    && auth.is_none()
            }),
            "stale requests must not transmit credentials after revoke+re-pair: {log:?}"
        );
    }

    // Fresh requests on the new binding succeed and carry the NEW token.
    let (relay, _) = Sessions::relay_shared(&sessions, &node, None)
        .await
        .unwrap();
    assert_eq!(
        relay
            .request("POST", "/pakka-webui/rpc", Some("{}".into()))
            .await
            .unwrap()
            .status,
        200
    );
    let (relay, _) = Sessions::relay_shared(&sessions, &node, None)
        .await
        .unwrap();
    assert_eq!(
        relay
            .asset("/pakka-webui/ext-assets/book/index.js")
            .await
            .unwrap()
            .status,
        200
    );
    let (relay, _) = Sessions::relay_shared(&sessions, &node, None)
        .await
        .unwrap();
    let mut chunks = Vec::new();
    relay
        .stream("/pakka-webui/events", |b| {
            chunks.extend_from_slice(b);
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(chunks, b"data: ok\n\n");

    let expected_bearer = format!("Bearer {new_token}");
    let log = recorded.lock();
    for prefix in [
        "POST /pakka-webui/rpc ",
        "GET /pakka-webui/ext-assets/book/index.js ",
        "GET /pakka-webui/events ",
    ] {
        assert!(
            log.iter().any(|(line, auth)| line.starts_with(prefix)
                && auth.as_deref() == Some(&expected_bearer)),
            "missing authorized fresh request for {prefix}: {log:?}"
        );
    }
    server.abort();
}

#[tokio::test]
async fn late_ping_and_relay_after_forget_or_rotation_cannot_revoke_or_repin() {
    use pakka_gui_host_core::{error::HostError, pairing::Pairing};
    use std::sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    };
    use tokio::sync::{Mutex as AsyncMutex, Notify};

    let ping1 = signed_ping_with_seed(21);
    let node1 = ping1["nodeId"].as_str().unwrap().to_owned();
    let fp1 = ping1["fingerprint"].as_str().unwrap().to_owned();

    let ping2 = signed_ping_with_seed(22);
    let node2 = ping2["nodeId"].as_str().unwrap().to_owned();
    let fp2 = ping2["fingerprint"].as_str().unwrap().to_owned();
    let token2 = "K".repeat(43);

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ep = format!("http://{}", listener.local_addr().unwrap());

    let hold_pings = Arc::new(AtomicBool::new(false));
    let parked = Arc::new(AtomicUsize::new(0));
    let all_parked = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let current_ping = Arc::new(parking_lot::Mutex::new(ping1.to_string()));
    let current_issued = Arc::new(parking_lot::Mutex::new((
        node1.clone(),
        fp1.clone(),
        "J".repeat(43),
    )));

    let server = {
        let hold_pings = hold_pings.clone();
        let parked = parked.clone();
        let all_parked = all_parked.clone();
        let release = release.clone();
        let current_ping = current_ping.clone();
        let current_issued = current_issued.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let hold_pings = hold_pings.clone();
                let parked = parked.clone();
                let all_parked = all_parked.clone();
                let release = release.clone();
                let current_ping = current_ping.clone();
                let current_issued = current_issued.clone();
                tokio::spawn(async move {
                    let (req_line, _) = read_http_head(&mut stream).await;
                    if req_line.starts_with("GET /pakka-webui/ping ") {
                        // Snapshot the ping body at arrival time (old key before rotation).
                        let body = current_ping.lock().clone();
                        if hold_pings.load(Ordering::SeqCst) {
                            let n = parked.fetch_add(1, Ordering::SeqCst) + 1;
                            if n == 3 {
                                all_parked.notify_one();
                            }
                            release.notified().await;
                        }
                        write_http_response(&mut stream, "application/json", &body).await;
                    } else if req_line.starts_with("POST /pakka-webui/token-exchange ") {
                        let (n, f, t) = current_issued.lock().clone();
                        let body = serde_json::json!({
                            "kind": "pakka.token.issued",
                            "nodeId": n,
                            "fingerprint": f,
                            "sessionToken": t,
                            "expiresAt": u64::MAX
                        })
                        .to_string();
                        write_http_response(&mut stream, "application/json", &body).await;
                    } else {
                        write_http_response(&mut stream, "application/json", "{\"ok\":true}").await;
                    }
                });
            }
        })
    };

    let dir = tempfile::tempdir().unwrap();
    let sessions = Arc::new(AsyncMutex::new(Sessions::open(dir.path().into()).unwrap()));

    // Pair node1 first.
    let pair1 = Pairing::parse(&format!(
        "pakka://pair?v=1&node={node1}&fp={fp1}&token={}&ep={ep}",
        "c".repeat(32)
    ))
    .unwrap();
    sessions.lock().await.exchange(pair1, &ep).await.unwrap();

    // Suspend relay_shared, ping_shared, and observe_and_check_auth in ping (observing old key node1).
    hold_pings.store(true, Ordering::SeqCst);
    let stale_relay = {
        let s = sessions.clone();
        let id = node1.clone();
        tokio::spawn(async move { Sessions::relay_shared(&s, &id, None).await.map(|_| ()) })
    };
    let stale_ping = {
        let s = sessions.clone();
        let e = ep.clone();
        tokio::spawn(async move { Sessions::ping_shared(&s, &e, None).await.map(|_| ()) })
    };
    let stale_observe = {
        let s = sessions.clone();
        let e = ep.clone();
        tokio::spawn(async move { Sessions::observe_and_check_auth(&s, &e).await.map(|_| ()) })
    };

    all_parked.notified().await;
    hold_pings.store(false, Ordering::SeqCst);

    // Rotate server to node2, forget node1, and pair node2.
    *current_ping.lock() = ping2.to_string();
    *current_issued.lock() = (node2.clone(), fp2.clone(), token2.clone());
    let pair2 = Pairing::parse(&format!(
        "pakka://pair?v=1&node={node2}&fp={fp2}&token={}&ep={ep}",
        "d".repeat(32)
    ))
    .unwrap();
    {
        let mut guard = sessions.lock().await;
        guard.forget(&node1, &fp1).unwrap();
        guard.exchange(pair2, &ep).await.unwrap();
    }

    // Release the 3 stale pings carrying node1's old key (which mismatches node2).
    release.notify_waiters();
    assert_eq!(stale_relay.await.unwrap(), Err(HostError::Unauthenticated));
    assert_eq!(stale_ping.await.unwrap(), Err(HostError::LocalStateChanged));
    assert_eq!(
        stale_observe.await.unwrap(),
        Err(HostError::LocalStateChanged)
    );

    // Node2 must still be pinned, bound, and authorized!
    {
        let guard = sessions.lock().await;
        assert_eq!(
            guard.pins.at_endpoint(&ep).map(|p| p.node_id.as_str()),
            Some(node2.as_str())
        );
        assert!(guard.bindings.contains_key(&node2));
        assert!(guard.vault.get_valid_token(&node2, 0).unwrap().is_some());
    }
    let (relay2, _) = Sessions::relay_shared(&sessions, &node2, None)
        .await
        .unwrap();
    assert_eq!(
        relay2
            .request("POST", "/pakka-webui/rpc", Some("{}".into()))
            .await
            .unwrap()
            .status,
        200
    );

    // Also verify late ping after forget (WITHOUT re-pair) does not re-pin node2.
    parked.store(2, Ordering::SeqCst); // next single ping hits n == 3
    hold_pings.store(true, Ordering::SeqCst);
    let late_ping = {
        let s = sessions.clone();
        let e = ep.clone();
        tokio::spawn(async move { Sessions::ping_shared(&s, &e, None).await.map(|_| ()) })
    };
    all_parked.notified().await;
    hold_pings.store(false, Ordering::SeqCst);
    sessions.lock().await.forget(&node2, &fp2).unwrap();
    release.notify_waiters();
    assert_eq!(late_ping.await.unwrap(), Err(HostError::LocalStateChanged));
    {
        let guard = sessions.lock().await;
        assert!(guard.pins.get(&node2).is_none());
        assert!(guard.pins.at_endpoint(&ep).is_none());
    }
    server.abort();
}

#[tokio::test]
async fn revoking_node_b_does_not_interrupt_concurrent_relay_for_node_a() {
    use pakka_gui_host_core::pairing::Pairing;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use tokio::sync::{Mutex as AsyncMutex, Notify};

    let ping_a = signed_ping_with_seed(31);
    let node_a = ping_a["nodeId"].as_str().unwrap().to_owned();
    let fp_a = ping_a["fingerprint"].as_str().unwrap().to_owned();

    let ping_b = signed_ping_with_seed(32);
    let node_b = ping_b["nodeId"].as_str().unwrap().to_owned();
    let fp_b = ping_b["fingerprint"].as_str().unwrap().to_owned();

    let spawn_node = |ping: serde_json::Value,
                      node: String,
                      fp: String,
                      tok: String,
                      hold: Arc<AtomicBool>,
                      parked: Arc<Notify>,
                      release: Arc<Notify>| async move {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ep = format!("http://{}", listener.local_addr().unwrap());
        let ping_body = ping.to_string();
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let ping_body = ping_body.clone();
                let node = node.clone();
                let fp = fp.clone();
                let tok = tok.clone();
                let hold = hold.clone();
                let parked = parked.clone();
                let release = release.clone();
                tokio::spawn(async move {
                    let (req_line, _) = read_http_head(&mut stream).await;
                    if req_line.starts_with("GET /pakka-webui/ping ") {
                        if hold.load(Ordering::SeqCst) {
                            parked.notify_one();
                            release.notified().await;
                        }
                        write_http_response(&mut stream, "application/json", &ping_body).await;
                    } else if req_line.starts_with("POST /pakka-webui/token-exchange ") {
                        let body = serde_json::json!({
                            "kind": "pakka.token.issued",
                            "nodeId": node,
                            "fingerprint": fp,
                            "sessionToken": tok,
                            "expiresAt": u64::MAX
                        })
                        .to_string();
                        write_http_response(&mut stream, "application/json", &body).await;
                    } else {
                        write_http_response(&mut stream, "application/json", "{\"ok\":true}").await;
                    }
                });
            }
        });
        (ep, task)
    };

    let hold_a = Arc::new(AtomicBool::new(false));
    let parked_a = Arc::new(Notify::new());
    let release_a = Arc::new(Notify::new());
    let (ep_a, srv_a) = spawn_node(
        ping_a,
        node_a.clone(),
        fp_a.clone(),
        "A".repeat(43),
        hold_a.clone(),
        parked_a.clone(),
        release_a.clone(),
    )
    .await;
    let (ep_b, srv_b) = spawn_node(
        ping_b,
        node_b.clone(),
        fp_b.clone(),
        "B".repeat(43),
        Arc::new(AtomicBool::new(false)),
        Arc::new(Notify::new()),
        Arc::new(Notify::new()),
    )
    .await;

    let dir = tempfile::tempdir().unwrap();
    let sessions = Arc::new(AsyncMutex::new(Sessions::open(dir.path().into()).unwrap()));
    {
        let mut g = sessions.lock().await;
        let pa = Pairing::parse(&format!(
            "pakka://pair?v=1&node={node_a}&fp={fp_a}&token={}&ep={ep_a}",
            "e".repeat(32)
        ))
        .unwrap();
        let pb = Pairing::parse(&format!(
            "pakka://pair?v=1&node={node_b}&fp={fp_b}&token={}&ep={ep_b}",
            "f".repeat(32)
        ))
        .unwrap();
        g.exchange(pa, &ep_a).await.unwrap();
        g.exchange(pb, &ep_b).await.unwrap();
    }

    hold_a.store(true, Ordering::SeqCst);
    let task_a = {
        let s = sessions.clone();
        let id = node_a.clone();
        tokio::spawn(async move {
            let (relay, _) = Sessions::relay_shared(&s, &id, None).await?;
            relay
                .request("POST", "/pakka-webui/rpc", Some("{}".into()))
                .await
        })
    };

    parked_a.notified().await;
    hold_a.store(false, Ordering::SeqCst);

    // Revoke and re-pair node B while node A's relay is in flight.
    {
        let mut g = sessions.lock().await;
        g.revoke(&node_b).unwrap();
        let pb2 = Pairing::parse(&format!(
            "pakka://pair?v=1&node={node_b}&fp={fp_b}&token={}&ep={ep_b}",
            "g".repeat(32)
        ))
        .unwrap();
        g.exchange(pb2, &ep_b).await.unwrap();
    }

    release_a.notify_one();
    assert_eq!(task_a.await.unwrap().unwrap().status, 200);
    srv_a.abort();
    srv_b.abort();
}
