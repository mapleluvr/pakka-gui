use pakka_gui_host_core::{transport::*, vault::*};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};
async fn server(reply: Vec<u8>) -> (String, tokio::task::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = vec![];
        while !request.ends_with(b"\r\n\r\n") {
            let byte = socket.read_u8().await.unwrap();
            request.push(byte);
        }
        socket.write_all(&reply).await.ok();
        String::from_utf8(request).unwrap()
    });
    (origin, task)
}
fn vault() -> MemoryVault {
    let v = MemoryVault::default();
    v.store_token("node", Secret::new("A".repeat(43)), u64::MAX)
        .unwrap();
    v
}
#[tokio::test]
async fn sse_stream_and_json_use_scoped_bearer() {
    let http = NativeTransport::new().unwrap();
    for sse in [false, true] {
        let body = if sse {
            "data: café\n\ndata: 2\n\n"
        } else {
            "{}"
        };
        let mime = if sse {
            "text/event-stream"
        } else {
            "application/json"
        };
        let (origin, req) = server(
            format!("HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nConnection: close\r\n\r\n{body}")
                .into_bytes(),
        )
        .await;
        let relay = http.authorized(&origin, "node", &vault()).unwrap();
        let mut out = vec![];
        if sse {
            relay
                .stream("/pakka-webui/events", |chunk| {
                    out.extend_from_slice(chunk);
                    Ok(())
                })
                .await
                .unwrap();
        } else {
            out = relay
                .request("GET", "/pakka-webui/modpack", None)
                .await
                .unwrap()
                .bytes;
        }
        assert_eq!(out, body.as_bytes());
        let header = req.await.unwrap();
        assert!(header.contains(&format!("authorization: Bearer {}", "A".repeat(43))));
    }
}
#[tokio::test]
async fn unknown_length_body_is_counted_and_oversize_request_fails_before_send() {
    let http = NativeTransport::new().unwrap();
    let mut reply = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
    reply.resize(reply.len() + JSON_CAP + 1, b'x');
    let (origin, server_task) = server(reply).await;
    let relay = http.authorized(&origin, "node", &vault()).unwrap();
    assert!(matches!(
        relay
            .request("POST", "/resource", Some("x".repeat(JSON_CAP + 1)))
            .await,
        Err(HostError::TooLarge)
    ));
    assert!(matches!(
        relay.request("GET", "/resource", None).await,
        Err(HostError::TooLarge)
    ));
    server_task.await.unwrap();
}
#[tokio::test]
async fn caps_scoping_and_redirects() {
    let http = NativeTransport::new().unwrap();
    let v = vault();
    for (path, cap) in [
        ("/pakka-webui/modpack", JSON_CAP),
        ("/assets/test", ASSET_CAP),
    ] {
        let (origin, _) =
            server(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", cap + 1).into_bytes())
                .await;
        let relay = http.authorized(&origin, "node", &v).unwrap();
        let error = if cap == JSON_CAP {
            relay.request("GET", path, None).await.err()
        } else {
            relay.asset(path).await.err()
        };
        assert!(matches!(error, Some(HostError::TooLarge)));
    }
    let (origin, _) = server(
        b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/other\r\nContent-Length: 0\r\n\r\n"
            .to_vec(),
    )
    .await;
    let relay = http.authorized(&origin, "node", &v).unwrap();
    for bad in [
        "//elsewhere/a",
        "/\\elsewhere/a",
        "https://elsewhere",
        "/pakka-webui/token-exchange",
        "/foo/../pakka-webui/token-exchange",
    ] {
        assert!(relay.request("POST", bad, None).await.is_err());
    }
    assert_eq!(
        relay
            .request("GET", "/resource", None)
            .await
            .unwrap()
            .status,
        302
    );
}
