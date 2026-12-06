use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use ed25519_dalek::{pkcs8::EncodePublicKey, Signer, SigningKey};
use pakka_gui_host_core::{pairing::Pairing, share_inbox::*, tofu::*, vault::*};
use sha2::{Digest, Sha256};

fn ping(seed: u8, boot: &str) -> GuiNodePingResponse {
    ping_at(seed, boot, 1000)
}
fn ping_at(seed: u8, boot: &str, timestamp: u64) -> GuiNodePingResponse {
    let key = SigningKey::from_bytes(&[seed; 32]);
    let der = key.verifying_key().to_public_key_der().unwrap();
    let hash = Sha256::digest(der.as_bytes());
    let node = format!("node_{}", URL_SAFE_NO_PAD.encode(&hash[..16]));
    let sig = key.sign(format!("pakka-ping-v1\n{node}\n{boot}\n{timestamp}").as_bytes());
    serde_json::from_value(serde_json::json!({"kind":"pakka.node.ping","schema":1,"nodeId":node,"bootId":boot,"timestamp":timestamp,"publicKey":STANDARD.encode(der.as_bytes()),"fingerprint":format!("ed25519-sha256:{hash:x}"),"signature":URL_SAFE_NO_PAD.encode(sig.to_bytes()),"serverId":boot,"displayName":"Demo","protocol":{"pocketVersion":1,"pocketMin":1,"pocketMax":1,"webuiServiceApi":1,"extensionRpcApi":1,"uiApiSupported":[1,2]},"summary":{"personalMode":true,"extensionCount":0}})).unwrap()
}
#[test]
fn observe_accepts_only_fresh_signed_timestamps() {
    let now = 400_000;
    for timestamp in [
        1,
        now - 300_001,
        now - 300_000,
        now + 300_000,
        now + 300_001,
        u64::MAX,
    ] {
        let mut pins = PinRegistry::default();
        let p = ping_at(1, "boot", timestamp);
        let result = pins.observe(&p, None, "https://one", now);
        if timestamp.abs_diff(now) <= 300_000 {
            assert_eq!(result.unwrap(), PinStatus::FirstPin);
        } else {
            assert!(matches!(result, Err(HostError::InvalidPing)), "{timestamp}");
            assert!(pins.get(&p.node_id).is_none());
        }
    }
}
#[test]
fn pairing_is_bounded_unambiguous_and_redacted() {
    let p = ping(1, "boot");
    let token = "abcdefghijklmnopqrstuv";
    let uri=format!("pakka://pair?v=1&node={}&fp={}&token={token}&ep=http%3A%2F%2F10.1.2.3%3A8854&ep=https://example.org:443/&name=My+Node",p.node_id,p.fingerprint);
    let pair = Pairing::parse(&uri).unwrap();
    assert_eq!(
        pair.endpoints,
        ["http://10.1.2.3:8854", "https://example.org"]
    );
    assert_eq!(pair.name.as_deref(), Some("My Node"));
    assert!(!format!("{pair:?}").contains(token));
    for bad in [
        uri.replace("v=1", "v=2"),
        uri.replace("pair?", "pair/evil?"),
        uri.replace("pakka:", "https:"),
        format!("{uri}&token={token}"),
        uri.replace("node_", "bad_"),
        uri.replace("sha256:", "md5:"),
        uri.replace(token, "t"),
        uri.replace(token, &"x".repeat(300)),
        uri.replace(token, "abcdefghij%0Aklmnopqrst"),
        uri.replace("https://example.org", "https://user@example.org"),
        uri.replace("https://example.org", "ftp://example.org"),
        format!("{uri}#fragment"),
    ] {
        assert!(Pairing::parse(&bad).is_err());
    }
}
#[test]
fn signature_identity_and_pins() {
    let p = ping(1, "boot");
    let mut pins = PinRegistry::default();
    assert_eq!(
        pins.observe(&p, None, "https://one", 1).unwrap(),
        PinStatus::FirstPin
    );
    assert_eq!(
        pins.observe(&p, None, "https://one", 2).unwrap(),
        PinStatus::VerifiedMatch
    );
    assert_eq!(
        pins.observe(&ping(1, "next"), None, "https://one", 3)
            .unwrap(),
        PinStatus::VerifiedReboot
    );
    let mut evil = ping(2, "next");
    assert!(matches!(
        verify_ping_signature(&evil, Some(&p.fingerprint), 1000),
        Err(HostError::FingerprintMismatch)
    ));
    evil.node_id = p.node_id.clone();
    assert!(matches!(
        pins.observe(&evil, None, "https://one", 4),
        Err(HostError::FingerprintMismatch)
    ));
    let mut changed = p.clone();
    changed.timestamp += 1;
    assert!(verify_ping_signature(&changed, None, 1000).is_err());
    let mut raw = p;
    raw.public_key = STANDARD.encode([0; 32]);
    assert!(verify_ping_signature(&raw, None, 1000).is_err());
}
#[test]
fn legacy_pins_keep_observed_origins_without_reserving_unsigned_candidates() {
    let p = ping(1, "boot");
    let mut pins = PinRegistry::default();
    pins.observe(&p, None, "https://known", 1000).unwrap();
    let mut saved = serde_json::to_value(pins).unwrap();
    let old = &mut saved[&p.node_id];
    old.as_object_mut().unwrap().remove("observedEndpoints");
    old["approvedEndpoints"] = serde_json::json!(["https://known", "https://unsigned"]);
    let pins: PinRegistry = serde_json::from_value(saved).unwrap();
    assert_eq!(
        pins.at_endpoint("https://known").unwrap().node_id,
        p.node_id
    );
    assert!(pins.at_endpoint("https://unsigned").is_none());
    assert!(pins.get(&p.node_id).unwrap().approved_endpoints.is_empty());
}
#[test]
fn valid_signature_requires_complete_protocol_and_summary() {
    use serde_json::{from_value, json, to_value};
    let good = to_value(ping(3, "boot")).unwrap();
    for section in ["protocol", "summary"] {
        for key in good[section].as_object().unwrap().keys() {
            for missing in [true, false] {
                let mut body = good.clone();
                if missing {
                    body[section].as_object_mut().unwrap().remove(key);
                } else {
                    body[section][key] = json!("wrong type");
                }
                assert!(
                    from_value::<GuiNodePingResponse>(body).is_err(),
                    "{section}.{key}"
                );
            }
        }
    }
}
#[test]
fn signed_ping_requires_object_sections() {
    use serde_json::{from_slice, json, to_value, to_vec};
    let ping = ping(3, "boot");
    verify_ping_signature(&ping, None, 1000).unwrap();
    let good = to_value(ping).unwrap();
    for (field, positional) in [
        ("protocol", json!([1, 1, 1, 1, 1, [1, 2]])),
        ("summary", json!([true, 0])),
    ] {
        let mut body = good.clone();
        for invalid in [positional, json!(null), json!(false), json!(42), json!("")] {
            body[field] = invalid;
            assert!(
                from_slice::<GuiNodePingResponse>(&to_vec(&body).unwrap()).is_err(),
                "accepted {field} = {}",
                body[field]
            );
        }
    }
}
fn exercise(v: &dyn CredentialVault) {
    let token = "A".repeat(43);
    v.store_token("node", Secret::new(token.clone()), 2000)
        .unwrap();
    let s = v.get_valid_token("node", 1999).unwrap().unwrap();
    assert_eq!(s.expose(), token);
    assert!(!format!("{s:?}").contains(&token));
    assert_eq!(v.list_authenticated_nodes(1999).unwrap(), ["node"]);
    assert!(v.get_valid_token("node", 2000).unwrap().is_none());
    assert!(v.list_authenticated_nodes(2000).unwrap().is_empty());
    v.revoke_token("node").unwrap();
    v.revoke_token("node").unwrap();
}
#[test]
fn memory_vault_contract() {
    exercise(&MemoryVault::default());
}
#[test]
fn encrypted_vault_reopens_and_rejects_tampering() {
    check_file_vault(|path| EncryptedFileVault::new(path, [1; 32]));
}
#[cfg(windows)]
#[test]
fn windows_user_vault_reopens_and_rejects_tampering() {
    check_file_vault(EncryptedFileVault::for_windows_user);
}
fn check_file_vault(open: impl Fn(std::path::PathBuf) -> EncryptedFileVault + Send + Sync + 'static) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("vault");
    let v = open(path.clone());
    exercise(&v);
    let tok1 = "A".repeat(43);
    let tok2 = "B".repeat(43);
    let tok3 = "C".repeat(43);
    v.store_token("node", Secret::new(tok1.clone()), 3000)
        .unwrap();
    let v2 = open(path.clone());
    // Warm the cache on v2 and verify expiry is still evaluated against current now_ms on hits.
    assert_eq!(
        v2.get_valid_token("node", 2999)
            .unwrap()
            .unwrap()
            .expose(),
        tok1
    );
    assert!(v2.get_valid_token("node", 3000).unwrap().is_none());

    // 1. Valid external replacement with same length and restored mtime is immediately visible.
    let orig_mtime = std::fs::metadata(&path).unwrap().modified().unwrap();
    let orig_len = std::fs::metadata(&path).unwrap().len();
    let ext = open(path.clone());
    ext.store_token("node", Secret::new(tok2.clone()), 4000)
        .unwrap();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(orig_mtime)
        .unwrap();
    assert_eq!(
        v2.get_valid_token("node", 3500)
            .unwrap()
            .unwrap()
            .expose(),
        tok2
    );

    // 2. External deletion and recreation are immediately visible.
    std::fs::remove_file(&path).unwrap();
    assert!(v2.get_valid_token("node", 1).unwrap().is_none());
    assert!(v2.list_authenticated_nodes(1).unwrap().is_empty());
    ext.store_token("node", Secret::new(tok3.clone()), 5000)
        .unwrap();
    assert_eq!(
        v2.get_valid_token("node", 1).unwrap().unwrap().expose(),
        tok3
    );

    // 3. Same-length + restored-mtime 1-bit ciphertext corruption is immediately rejected by warm cache.
    let before_tamper_mtime = std::fs::metadata(&path).unwrap().modified().unwrap();
    let mut bytes = std::fs::read(&path).unwrap();
    let before_tamper_len = bytes.len() as u64;
    assert!(!bytes.windows(43).any(|s| s == [b'C'; 43]));
    *bytes.last_mut().unwrap() ^= 1;
    std::fs::write(&path, &bytes).unwrap();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(before_tamper_mtime)
        .unwrap();
    assert_eq!(std::fs::metadata(&path).unwrap().len(), before_tamper_len);
    assert_eq!(
        std::fs::metadata(&path).unwrap().modified().unwrap(),
        before_tamper_mtime
    );
    assert!(matches!(
        v2.get_valid_token("node", 1),
        Err(HostError::Vault)
    ));
    assert!(matches!(
        v2.list_authenticated_nodes(1),
        Err(HostError::Vault)
    ));
    let _ = orig_len;

    // 4. Concurrent multi-thread reads + writes/revokes stay error-free and consistent.
    let cpath = dir.path().join("concurrent.vault");
    let shared = std::sync::Arc::new(open(cpath));
    shared
        .store_token("steady", Secret::new("S".repeat(43)), u64::MAX)
        .unwrap();
    let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut readers = Vec::new();
    for _ in 0..4 {
        let s = shared.clone();
        let d = done.clone();
        readers.push(std::thread::spawn(move || {
            let mut reads = 0usize;
            while reads < 150 || !d.load(std::sync::atomic::Ordering::Relaxed) {
                let tok = s
                    .get_valid_token("steady", 1)
                    .expect("concurrent vault read must succeed")
                    .expect("steady token must remain present");
                assert_eq!(tok.expose(), "S".repeat(43));
                let _ = s
                    .list_authenticated_nodes(1)
                    .expect("concurrent list must succeed");
                reads += 1;
                if reads >= 600 {
                    break;
                }
            }
        }));
    }
    let mut writers = Vec::new();
    for w in 0..2u8 {
        let s = shared.clone();
        writers.push(std::thread::spawn(move || {
            let key = format!("worker-{w}");
            let tok = if w == 0 { "X".repeat(43) } else { "Y".repeat(43) };
            for i in 0..40u64 {
                s.store_token(&key, Secret::new(tok.clone()), 10_000 + i)
                    .expect("concurrent store_token must succeed");
                if i % 2 == 0 {
                    s.revoke_token(&key)
                        .expect("concurrent revoke_token must succeed");
                }
            }
        }));
    }
    for wh in writers {
        wh.join().unwrap();
    }
    done.store(true, std::sync::atomic::Ordering::Relaxed);
    for rh in readers {
        rh.join().unwrap();
    }
    assert!(shared.get_valid_token("steady", 1).unwrap().is_some());
}
#[test]
fn file_only_share_retains_ordered_content_references() {
    let mut ingress = url::Url::parse("pakka://share").unwrap();
    ingress
        .query_pairs_mut()
        .append_pair("file", "content://provider/a")
        .append_pair("file", "content://provider/b?q=1&x=2");
    let item = SharedCaptureItem::from_share_uri(&ingress, "id".into(), 42).unwrap();
    let wire = serde_json::to_value(item).unwrap();
    assert_eq!(wire["receivedAt"], 42);
    assert_eq!(
        wire["files"],
        serde_json::json!(["content://provider/a", "content://provider/b?q=1&x=2"])
    );
    let other = url::Url::parse("pakka://share?file=javascript:invalid").unwrap();
    assert!(SharedCaptureItem::from_share_uri(&other, "id".into(), 42).is_none());
}
#[test]
fn bounded_inbox_peeks_until_ack() {
    let mut q = ShareInbox::default();
    for i in 0..34 {
        q.push(SharedCaptureItem {
            id: i.to_string(),
            received_at: i,
            files: vec![],
            title: None,
            text: Some("hello".into()),
            url: None,
            target_hint: None,
        });
    }
    let items = q.drain();
    assert_eq!(items.len(), 32);
    let wire = serde_json::to_value(&items[0]).unwrap();
    assert_eq!(wire["receivedAt"], 2);
    assert!(wire.get("receivedAtMs").is_none());
    assert!(wire.get("files").is_none());
    assert_eq!(items[0].id, "2");
    q.ack_share_item("2");
    q.ack_share_item("2");
    assert_eq!(q.drain()[0].id, "3");
}
