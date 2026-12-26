use pakka_gui_host_core::{transport::*, vault::*};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::oneshot,
    time::{timeout, Duration},
};
#[tokio::test]
async fn active_sse_stops_at_credential_deadline() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (seen, wait) = oneshot::channel();
    let server = tokio::spawn(async move {
        let (mut s, _) = listener.accept().await.unwrap();
        let mut header = vec![];
        while !header.ends_with(b"\r\n\r\n") {
            header.push(s.read_u8().await.unwrap());
        }
        s.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: open\n\n")
            .await
            .unwrap();
        wait.await.unwrap();
        tokio::time::advance(Duration::from_secs(2)).await;
        let _ = s.write_all(b"data: late\n\n").await;
    });
    let vault = MemoryVault::default();
    vault
        .store_token(
            "node",
            Secret::new("t".repeat(43)),
            pakka_gui_host_core::error::now_ms() + 1000,
        )
        .unwrap();
    let relay = NativeTransport::new()
        .unwrap()
        .authorized(&origin, "node", &vault)
        .unwrap();
    let mut seen = Some(seen);
    let mut bytes = Vec::new();
    let result = relay
        .stream("/events", |chunk| {
            bytes.extend_from_slice(chunk);
            if bytes.ends_with(b"\n\n") {
                if let Some(seen) = seen.take() {
                    tokio::time::pause();
                    seen.send(()).unwrap();
                }
            }
            Ok(())
        })
        .await;
    server.await.unwrap();
    assert!(matches!(result, Err(HostError::Unauthenticated)));
    assert_eq!(bytes, b"data: open\n\n");
}

#[tokio::test]
async fn first_sse_event_arrives_while_connection_is_open() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (seen, wait) = oneshot::channel();
    let server = tokio::spawn(async move {
        let (mut s, _) = listener.accept().await.unwrap();
        let mut header = vec![];
        while !header.ends_with(b"\r\n\r\n") {
            header.push(s.read_u8().await.unwrap());
        }
        s.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: 1\n\n").await.unwrap();
        timeout(Duration::from_secs(3), wait)
            .await
            .unwrap()
            .unwrap();
        s.write_all(b"data: 2\n\n").await.unwrap();
    });
    let vault = MemoryVault::default();
    vault
        .store_token("node", Secret::new("t".repeat(43)), u64::MAX)
        .unwrap();
    let relay = NativeTransport::new()
        .unwrap()
        .authorized(&origin, "node", &vault)
        .unwrap();
    let mut bytes = Vec::new();
    let mut seen = Some(seen);
    relay
        .stream("/events", |part| {
            bytes.extend_from_slice(part);
            if bytes.ends_with(b"\n\n") {
                if let Some(notify) = seen.take() {
                    notify.send(()).unwrap()
                }
            }
            Ok(())
        })
        .await
        .unwrap();
    server.await.unwrap();
    assert_eq!(bytes, b"data: 1\n\ndata: 2\n\n");
}
