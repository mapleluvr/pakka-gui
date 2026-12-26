use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use ed25519_dalek::{pkcs8::EncodePublicKey, Signer, SigningKey};
use pakka_gui_host_core::{
    error::HostError,
    pairing::Pairing,
    transport::NativeTransport,
    vault::{CredentialVault, MemoryVault},
};
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};

#[tokio::test]
async fn exchange_checks_signature_before_spending_code_and_validates_issued_identity() {
    for variant in [
        "stale",
        "future",
        "valid",
        "tampered",
        "wrong-node",
        "unauthorized",
    ] {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", server.local_addr().unwrap());
        let key = SigningKey::from_bytes(&[7; 32]);
        let der = key.verifying_key().to_public_key_der().unwrap();
        let hash = Sha256::digest(der.as_bytes());
        let node = format!("node_{}", URL_SAFE_NO_PAD.encode(&hash[..16]));
        let fp = format!("ed25519-sha256:{hash:x}");
        let code = "t".repeat(32);
        let token = "b".repeat(43);
        let pair = Pairing::parse(&format!(
            "pakka://pair?v=1&node={node}&fp={fp}&token={code}&ep={endpoint}"
        ))
        .unwrap();
        let now = pakka_gui_host_core::error::now_ms();
        let timestamp = match variant {
            "stale" => 1,
            "future" => now + 600_000,
            _ => now,
        };
        let signature = key.sign(format!("pakka-ping-v1\n{node}\nboot\n{timestamp}").as_bytes());
        let ping = json!({"kind":"pakka.node.ping","schema":1,"nodeId":node,"serverId":"boot","bootId":"boot","displayName":"node","protocol":{"pocketVersion":1,"pocketMin":1,"pocketMax":1,"webuiServiceApi":1,"extensionRpcApi":1,"uiApiSupported":[1,2]},"summary":{"personalMode":true,"extensionCount":0},"publicKey":STANDARD.encode(der.as_bytes()),"fingerprint":fp,"signature":URL_SAFE_NO_PAD.encode(signature.to_bytes()),"timestamp":if variant=="tampered"{timestamp+1}else{timestamp}});
        let issued = json!({"kind":"pakka.token.issued","nodeId":if variant=="wrong-node"{"other"}else{&node},"bootId":"boot","fingerprint":fp,"sessionToken":token,"expiresAt":u64::MAX});
        let task = tokio::spawn(async move {
            for (path, body) in [
                ("/pakka-webui/ping", ping),
                ("/pakka-webui/token-exchange", issued),
            ] {
                let (mut socket, _) = server.accept().await.unwrap();
                let mut reader = BufReader::new(&mut socket);
                let mut line = String::new();
                reader.read_line(&mut line).await.unwrap();
                assert!(line.contains(path));
                let mut size = 0;
                loop {
                    line.clear();
                    reader.read_line(&mut line).await.unwrap();
                    if line == "\r\n" {
                        break;
                    }
                    assert!(!line.to_lowercase().starts_with("authorization:"));
                    if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                        size = n.trim().parse().unwrap();
                    }
                }
                if path.ends_with("token-exchange") {
                    let mut bytes = vec![0; size];
                    reader.read_exact(&mut bytes).await.unwrap();
                    let request: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                    assert_eq!(request, json!({"kind":"pair","token":code}));
                }
                let status = if variant == "unauthorized" && path.ends_with("token-exchange") {
                    "401 Unauthorized"
                } else {
                    "200 OK"
                };
                let wire=format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}");
                socket.write_all(wire.as_bytes()).await.unwrap();
                if matches!(variant, "tampered" | "stale" | "future") {
                    break;
                }
            }
        });
        let vault = MemoryVault::default();
        let result = NativeTransport::new()
            .unwrap()
            .exchange(&pair, &endpoint, &vault)
            .await;
        task.await.unwrap();
        match variant {
            "valid" => {
                result.unwrap();
                assert!(vault.get_valid_token(&node, 0).unwrap().is_some());
            }
            "unauthorized" => assert!(matches!(result, Err(HostError::Http(401)))),
            "wrong-node" => assert!(matches!(result, Err(HostError::FingerprintMismatch))),
            _ => assert!(matches!(result, Err(HostError::InvalidPing))),
        }
        if variant != "valid" {
            assert!(vault.list_authenticated_nodes(0).unwrap().is_empty())
        }
    }
}
