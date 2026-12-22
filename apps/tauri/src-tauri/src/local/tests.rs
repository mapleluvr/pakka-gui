use super::*;
use sha2::{Digest, Sha256};
use std::fs;
#[tokio::test]
async fn writer_recovery_checks_the_original_preview_and_never_replays_a_release() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let data = home.join("data");
    let session = "11111111-1111-4111-8111-111111111111";
    let storage = data.join("sessions").join(session);
    fs::create_dir_all(&storage).unwrap();
    fs::write(storage.join("main.sqlite"), "fixture").unwrap();
    fs::write(data.join("launcher-state.json"),serde_json::json!({"version":1,"sessionId":session,"sessionFile":storage.join("main.sqlite"),"phase":"ready"}).to_string()).unwrap();
    fs::write(home.join("digest"), "a".repeat(64)).unwrap();
    let entry = dir.path().join("writer.mjs");
    fs::write(&entry, r#"
      import fs from 'node:fs'; import path from 'node:path';
      const sessionId = "11111111-1111-4111-8111-111111111111";
      const storageDir = path.resolve("data", "sessions", sessionId);
      const confirmDigest = fs.readFileSync("digest","utf8");
      if(process.argv[2] !== "recover" || process.argv[3] !== "writer") process.exit(1);
      if(process.argv.length === 4) console.log(JSON.stringify({operation:"writer",sessionId,storageDir,pid:2147483646,writerState:"exited",confirmDigest,nonce:sessionId,relatedSessions:["22222222-2222-4222-8222-222222222222"]}));
      else {
        fs.appendFileSync("writes", "1");
        if(process.argv.slice(4).join(" ") !== "--confirm "+sessionId+" --expect-claim "+confirmDigest) process.exit(1);
        fs.writeFileSync("digest","c".repeat(64));
        console.log(JSON.stringify({status:"released",sessionId,pid:2147483646,storageFile:path.join(storageDir,"main.sqlite"),preservedClaim:path.resolve("maintenance", "claim.json")}));
      }
    "#).unwrap();
    let local = LocalState::open(dir.path().join("app"), vec![]).unwrap();
    local
        .registry
        .lock()
        .configure(LocalHostEnvConfig {
            node_path: None,
            cli_entry_path: Some(entry.to_string_lossy().into()),
        })
        .unwrap();
    let p = local
        .registry
        .lock()
        .save_profile(None, "Test".into(), home.to_string_lossy().into())
        .unwrap();
    let config = local.registry.lock().config();
    let target = WriterTarget::capture(&p, &config, session).await.unwrap();
    let plan = local.preview_writer(&p.id, &target).await.unwrap();
    assert!(plan
        .prompt()
        .contains("22222222-2222-4222-8222-222222222222"));
    assert!(plan.prompt().contains("仅处理"));
    fs::rename(storage.join("main.sqlite"), storage.join("moved.sqlite")).unwrap();
    assert_eq!(
        local.release_writer(&p.id, &plan).await,
        Err(HostError::LocalStateChanged)
    );
    fs::rename(storage.join("moved.sqlite"), storage.join("main.sqlite")).unwrap();
    assert!(!home.join("writes").exists());
    fs::write(home.join("digest"), "b".repeat(64)).unwrap();
    assert_eq!(
        local.release_writer(&p.id, &plan).await,
        Err(HostError::LocalStateChanged)
    );
    assert!(!home.join("writes").exists());
    let current = local.preview_writer(&p.id, &target).await.unwrap();
    local.release_writer(&p.id, &current).await.unwrap();
    assert_eq!(
        local.release_writer(&p.id, &current).await,
        Err(HostError::LocalStateChanged)
    );
    assert_eq!(fs::read_to_string(home.join("writes")).unwrap(), "1");
    fs::write(&entry, "process.exit(1)").unwrap();
    assert!(matches!(
        local.preview_writer(&p.id, &target).await,
        Err(HostError::LocalStateChanged)
    ));
}

#[tokio::test]
async fn upgrade_confirmation_cannot_follow_a_profile_to_another_home_or_replay() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    fs::create_dir(&home).unwrap();
    let entry = dir.path().join("preview.mjs");
    let manifest = dir.path().join("release.json");
    fs::write(&manifest, "{}").unwrap();
    fs::write(&entry, r#"
        const id = 'a'.repeat(64), session = '11111111-1111-4111-8111-111111111111';
        const target = { releaseId:id, sessionId:session, reopenProtocol:1 };
        console.log(JSON.stringify(process.argv.includes('--preflight')
            ? { ...target, status:'preflight', profiles:{ ...target, status:'compatible', binding:id, sessions:[{sessionId:session, reopen:'compatible'}] } }
            : { ...target, operation:'upgrade', supportsBoundRelease:true, version:'0.1.0', requiresConfirmation:session }));
    "#).unwrap();
    let local = LocalState::open(dir.path().join("app"), vec![]).unwrap();
    local
        .registry
        .lock()
        .configure(LocalHostEnvConfig {
            node_path: None,
            cli_entry_path: Some(entry.to_string_lossy().into()),
        })
        .unwrap();
    let p = local
        .registry
        .lock()
        .save_profile(None, "Test".into(), home.to_string_lossy().into())
        .unwrap();
    let offer = local.preview_upgrade(&p.id, &manifest).await.unwrap();
    let changed = dir.path().join("changed");
    fs::create_dir(&changed).unwrap();
    local
        .registry
        .lock()
        .save_profile(
            Some(p.id.clone()),
            "Test".into(),
            changed.to_string_lossy().into(),
        )
        .unwrap();
    assert!(matches!(
        local.apply_upgrade(&offer.token).await,
        Err(HostError::LocalStateChanged)
    ));
    assert!(matches!(
        local.apply_upgrade(&offer.token).await,
        Err(HostError::LocalStateChanged)
    ));
}

#[tokio::test]
async fn lifecycle_spawn_attach_pair_relay_legacy_stop_and_tofu() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    fs::create_dir(&home).unwrap();
    #[cfg(windows)]
    {
        let script="$p=$env:PAKKA_TEST_PRIVATE; $me=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; $acl=[System.Security.AccessControl.DirectorySecurity]::new(); $acl.SetOwner($me); $acl.SetAccessRuleProtection($true,$false); foreach($sid in @($me,[System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}; Set-Acl -LiteralPath $p -AclObject $acl";
        assert!(std::process::Command::new("pwsh")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("PAKKA_TEST_PRIVATE", &home)
            .status()
            .unwrap()
            .success());
    }
    let local = LocalState::open(dir.path().join("app"), vec![]).unwrap();
    // A stale default root must never select the wrong control for a live custom dataDir.
    let stale = home.join("data/pair-control");
    fs::create_dir_all(&stale).unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    listener.set_nonblocking(true).unwrap();
    let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let signal = done.clone();
    let thread = std::thread::spawn(move || {
        use std::io::{Read, Write};
        while !signal.load(std::sync::atomic::Ordering::Relaxed) {
            if let Ok((mut socket, _)) = listener.accept() {
                socket
                    .set_read_timeout(Some(std::time::Duration::from_secs(1)))
                    .unwrap();
                let _ = socket.read(&mut [0u8; 4096]);
                let _ = socket.write_all(
                    b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
                );
            } else {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
    });
    struct StaleServer(
        std::sync::Arc<std::sync::atomic::AtomicBool>,
        Option<std::thread::JoinHandle<()>>,
    );
    impl Drop for StaleServer {
        fn drop(&mut self) {
            self.0.store(true, std::sync::atomic::Ordering::Relaxed);
            self.1.take().unwrap().join().unwrap();
        }
    }
    let _stale_server = StaleServer(done, Some(thread));
    fs::write(
        stale.join("active.json"),
        serde_json::json!({"port":port,"secret":"s".repeat(43)}).to_string(),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(stale.join("active.json"), fs::Permissions::from_mode(0o600)).unwrap();
    }
    #[cfg(windows)]
    {
        // The stale control must still be owned by this user before its HTTP 404
        // can exercise fallback. Elevated runners default new files to Administrators.
        let script = "$ErrorActionPreference='Stop'; $p=$env:PAKKA_TEST_CONTROL; $me=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; $acl=[System.Security.AccessControl.FileSecurity]::new(); $acl.SetOwner($me); $acl.SetAccessRuleProtection($true,$false); foreach($sid in @($me,[System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))}; Set-Acl -LiteralPath $p -AclObject $acl";
        assert!(std::process::Command::new("pwsh")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("PAKKA_TEST_CONTROL", stale.join("active.json"))
            .status()
            .unwrap()
            .success());
    }
    let entry = home.join("daemon.mjs");
    fs::write(&entry, include_str!("tests/daemon.mjs")).unwrap();
    let digest = format!("{:x}", Sha256::digest(fs::read(&entry).unwrap()));
    fs::write(
        home.join("active-release.json"),
        serde_json::json!({"schema":2,"id":"test-release","entry":entry,"sha256":digest})
            .to_string(),
    )
    .unwrap();
    let p = local
        .registry
        .lock()
        .save_profile(None, "Mock".into(), home.to_string_lossy().into())
        .unwrap();
    let sessions = AsyncMutex::new(Sessions::open(dir.path().join("vault")).unwrap());
    let result = local
        .start_and_pair(
            &sessions,
            &p.id,
            Some(dir.path().to_string_lossy().as_ref()),
        )
        .await
        .unwrap();
    assert_eq!(result.action, "spawned");
    assert!(result.paired);
    #[cfg(windows)]
    {
        *sessions.lock().await = Sessions::open(dir.path().join("vault")).unwrap();
        let attached = local.start_and_pair(&sessions, &p.id, None).await.unwrap();
        assert_eq!(attached.action, "attached");
        assert!(
            !attached.paired,
            "GUI restart must reuse the original login"
        );
    }
    let body = serde_json::to_string(&result).unwrap();
    let control_record: serde_json::Value = serde_json::from_slice(
        &fs::read(home.join("custom-data/pair-control/active.json")).unwrap(),
    )
    .unwrap();
    let live_secret = control_record["secret"].as_str().unwrap().to_owned();
    for secret in [live_secret, "t".repeat(32), "b".repeat(43)] {
        assert!(!body.contains(&secret));
    }
    let (relay, _) = sessions
        .lock()
        .await
        .relay(&result.node_id, None)
        .await
        .unwrap();
    let reply = relay.request("GET", "/probe", None).await.unwrap();
    assert_eq!(reply.status, 200);
    let info: serde_json::Value = serde_json::from_slice(&reply.bytes).unwrap();
    assert_eq!(info["pairs"], 1);
    assert_eq!(info["args"], serde_json::json!(["--no-open"]));
    assert_eq!(info["release"], "test-release");
    assert_eq!(
        std::path::Path::new(info["cwd"].as_str().unwrap()),
        dir.path()
    );
    assert!(read_logs(&p, 1024).unwrap().contains("mock-ready"));
    assert!(
        local
            .preview_start_prompt(&sessions, &p.id, None)
            .await
            .unwrap()
            .is_none(),
        "already running & authorized session must require zero OS re-prompt"
    );
    fs::write(
        home.join("logs/gui-host.log"),
        "mock-ready http://127.0.0.1:8854/#session=SECRET_OWNER_TOKEN_1234567890 & ?token=PAIR_SECRET_ABCDEF1234567890\n",
    )
    .unwrap();
    let scrubbed = read_logs(&p, 4096).unwrap();
    assert!(!scrubbed.contains("SECRET_OWNER_TOKEN_1234567890"));
    assert!(!scrubbed.contains("PAIR_SECRET_ABCDEF1234567890"));
    assert!(scrubbed.contains("#session=[REDACTED]"));
    assert!(scrubbed.contains("?token=[REDACTED]"));
    local.record_picked_dir(&home.to_string_lossy());
    assert!(local.is_picked_dir(&home.to_string_lossy()));
    fs::write(
        home.join("custom-data/pakka-product-maintenance.json"),
        "{}",
    )
    .unwrap();
    let (a, b) = tokio::join!(
        local.start_and_pair(&sessions, &p.id, None),
        local.start_and_pair(&sessions, &p.id, None)
    );
    for r in [a.unwrap(), b.unwrap()] {
        assert_eq!(r.action, "attached");
        assert!(!r.paired);
        assert_eq!(r.profile.pid, result.profile.pid);
    }
    fs::remove_file(home.join("custom-data/pakka-product-maintenance.json")).unwrap();
    for legacy in [403, 404] {
        fs::write(home.join("legacy"), legacy.to_string()).unwrap();
        let s = local.supervisor.probe(&p).await.unwrap();
        assert_eq!(s.state, "running");
        assert!(!s.can_graceful_stop);
        assert!(matches!(
            local.stop(&p.id).await,
            Err(HostError::LocalStopUnsupported)
        ));
        sessions.lock().await.revoke(&result.node_id).unwrap();
        assert!(
            local
                .preview_start_prompt(&sessions, &p.id, None)
                .await
                .unwrap()
                .is_some(),
            "attaching to running instance without authorized vault token must prompt OS confirmation"
        );
        assert!(
            local
                .start_and_pair(&sessions, &p.id, None)
                .await
                .unwrap()
                .paired
        );
    }
    fs::remove_file(home.join("legacy")).unwrap();
    // Valid localhost origin in local-status must be accepted and paired cleanly.
    fs::write(home.join("use-localhost"), "1").unwrap();
    let lh_snap = local.supervisor.probe(&p).await.unwrap();
    assert_eq!(lh_snap.state, "running");
    assert!(lh_snap
        .origin
        .as_deref()
        .unwrap()
        .starts_with("http://localhost:"));
    let lh_res = local.start_and_pair(&sessions, &p.id, None).await.unwrap();
    assert!(lh_res.active_endpoint.starts_with("http://localhost:"));
    fs::remove_file(home.join("use-localhost")).unwrap();

    // Authenticated 503 OPENING must plan ConfirmWaitOpening and wait-to-attach instead of spawning a duplicate process.
    fs::write(home.join("force-opening"), "1").unwrap();
    assert_eq!(local.supervisor.probe(&p).await.unwrap().state, "opening");
    let opening_plan = local.plan_start(&sessions, &p.id, None).await.unwrap();
    assert!(matches!(opening_plan, StartPlan::ConfirmWaitOpening { .. }));
    let home_for_release = home.clone();
    let release_opening = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        fs::remove_file(home_for_release.join("force-opening")).unwrap();
    });
    let opening_attached = local
        .execute_start(&sessions, &p.id, &opening_plan)
        .await
        .unwrap();
    release_opening.await.unwrap();
    assert_eq!(opening_attached.action, "attached");
    assert_eq!(opening_attached.profile.pid, result.profile.pid);

    // Capture a stop plan bound to Daemon #1's specific launch identity before stopping it.
    let stop_plan_daemon1 = local.plan_stop(&p.id).await.unwrap();
    assert!(matches!(
        stop_plan_daemon1,
        StopPlan::ConfirmStop {
            target: StopTarget::Running { .. },
            ..
        }
    ));

    // Confirm-to-execute bindings: AuthorizedAttach must fail closed with LocalStateChanged if token revoked or daemon stopped, never spawning silently.
    let auth_plan = local.plan_start(&sessions, &p.id, None).await.unwrap();
    assert!(matches!(auth_plan, StartPlan::AuthorizedAttach { .. }));
    sessions.lock().await.revoke(&result.node_id).unwrap();
    assert!(matches!(
        local.execute_start(&sessions, &p.id, &auth_plan).await,
        Err(HostError::LocalStateChanged)
    ));
    let confirm_attach_plan = local.plan_start(&sessions, &p.id, None).await.unwrap();
    assert!(matches!(
        confirm_attach_plan,
        StartPlan::ConfirmAttach { .. }
    ));

    // Stop must wait until control remains in phase="stopping" and writer release finishes before reporting stopped.
    let _ = fs::remove_file(home.join("writer-released"));
    assert_eq!(
        local
            .execute_stop(&p.id, &stop_plan_daemon1)
            .await
            .unwrap()
            .state,
        "stopped"
    );
    assert!(home.join("writer-released").exists());
    assert!(!home.join("custom-data/pair-control/active.json").exists());

    // Once stopped, executing stale AuthorizedAttach, ConfirmAttach, or ConfirmWaitOpening must reject instead of spawning.
    for stale_plan in [&auth_plan, &confirm_attach_plan, &opening_plan] {
        assert!(matches!(
            local.execute_start(&sessions, &p.id, stale_plan).await,
            Err(HostError::LocalStateChanged)
        ));
    }
    assert_eq!(local.supervisor.probe(&p).await.unwrap().state, "stopped");

    // Capture ImmediateReject while blocked by maintenance; even after maintenance clears and a daemon starts,
    // executing ImmediateReject must NEVER attach, spawn, or pair.
    fs::write(
        home.join("custom-data/pakka-product-maintenance.json"),
        "{}",
    )
    .unwrap();
    let reject_plan = local.plan_start(&sessions, &p.id, None).await.unwrap();
    assert!(matches!(
        reject_plan,
        StartPlan::ImmediateReject {
            reason: HostError::MaintenanceBlocked,
            ..
        }
    ));
    assert!(reject_plan.prompt().is_none());
    fs::remove_file(home.join("custom-data/pakka-product-maintenance.json")).unwrap();

    // Mutating profile pakka_home invalidates pending StartPlan and StopPlan bindings.
    let spawn_plan = local.plan_start(&sessions, &p.id, None).await.unwrap();
    assert!(matches!(
        spawn_plan,
        StartPlan::ConfirmSpawn {
            expected_needs_init: false,
            initial_cwd: None,
            ..
        }
    ));
    let other_home = dir.path().join("other-home");
    fs::create_dir(&other_home).unwrap();
    local
        .registry
        .lock()
        .save_profile(
            Some(p.id.clone()),
            "Mock".into(),
            other_home.to_string_lossy().into(),
        )
        .unwrap();
    assert!(matches!(
        local.execute_start(&sessions, &p.id, &spawn_plan).await,
        Err(HostError::LocalStateChanged)
    ));
    assert!(matches!(
        local.execute_stop(&p.id, &stop_plan_daemon1).await,
        Err(HostError::LocalStateChanged)
    ));
    local
        .registry
        .lock()
        .save_profile(
            Some(p.id.clone()),
            "Mock".into(),
            home.to_string_lossy().into(),
        )
        .unwrap();

    // ConfirmSpawn for needs_init binds initial_cwd: if the home becomes initialized before execution,
    // execute_start must reject with LocalStateChanged instead of silently ignoring initial_cwd.
    let fresh_home = dir.path().join("fresh-init-home");
    fs::create_dir(&fresh_home).unwrap();
    let fresh_p = local
        .registry
        .lock()
        .save_profile(None, "Fresh".into(), fresh_home.to_string_lossy().into())
        .unwrap();
    let needs_cwd_reject = local
        .plan_start(&sessions, &fresh_p.id, None)
        .await
        .unwrap();
    assert!(matches!(
        needs_cwd_reject,
        StartPlan::ImmediateReject {
            reason: HostError::NeedsInitialCwd,
            ..
        }
    ));
    assert!(matches!(
        local
            .execute_start(&sessions, &fresh_p.id, &needs_cwd_reject)
            .await,
        Err(HostError::NeedsInitialCwd)
    ));
    let fresh_spawn_plan = local
        .plan_start(
            &sessions,
            &fresh_p.id,
            Some(dir.path().to_string_lossy().as_ref()),
        )
        .await
        .unwrap();
    assert!(matches!(
        fresh_spawn_plan,
        StartPlan::ConfirmSpawn {
            expected_needs_init: true,
            initial_cwd: Some(_),
            ..
        }
    ));
    fs::write(
        fresh_home.join("launch.json"),
        serde_json::json!({"version":1,"config":{"kind":"local","cwd":dir.path()}}).to_string(),
    )
    .unwrap();
    assert!(matches!(
        local
            .execute_start(&sessions, &fresh_p.id, &fresh_spawn_plan)
            .await,
        Err(HostError::LocalStateChanged)
    ));

    // Start Daemon #2 in the exact same pakka_home (new bootId + new pair-control secret).
    let restarted = local
        .supervisor
        .start(&p, &Default::default(), None)
        .await
        .unwrap();
    let origin = restarted.profile.origin.clone().unwrap();

    // Stale ImmediateReject must return its original rejection without pairing or attaching to Daemon #2.
    assert!(matches!(
        local.execute_start(&sessions, &p.id, &reject_plan).await,
        Err(HostError::MaintenanceBlocked)
    ));
    assert!(sessions
        .lock()
        .await
        .ping(&origin, Some(&result.node_id))
        .await
        .is_err());

    // Stale ConfirmSpawn (planned when stopped) must reject when Daemon #2 is already running, never attaching or pairing.
    assert!(matches!(
        local.execute_start(&sessions, &p.id, &spawn_plan).await,
        Err(HostError::LocalStateChanged)
    ));
    assert!(sessions
        .lock()
        .await
        .ping(&origin, Some(&result.node_id))
        .await
        .is_err());

    // Stale StopPlan from Daemon #1 must NOT stop Daemon #2 even though pakka_home and nodeId are identical.
    assert!(matches!(
        local.execute_stop(&p.id, &stop_plan_daemon1).await,
        Err(HostError::LocalStateChanged)
    ));
    let daemon2_probe = local.supervisor.probe(&p).await.unwrap();
    assert_eq!(daemon2_probe.state, "running");
    assert_eq!(daemon2_probe.pid, restarted.profile.pid);

    // A forged stored fingerprint at the next origin must hard-block exchange.
    let repaired = local.start_and_pair(&sessions, &p.id, None).await.unwrap();
    assert!(repaired.paired);
    assert_eq!(repaired.node_id, result.node_id);
    assert_ne!(repaired.active_endpoint, result.active_endpoint);
    let pin_dir = dir.path().join("tampered-pins");
    fs::create_dir(&pin_dir).unwrap();
    let mut pins: serde_json::Value =
        serde_json::from_slice(&fs::read(dir.path().join("vault/pins-v1.json")).unwrap()).unwrap();
    for (_, pin) in pins.as_object_mut().unwrap() {
        pin["observedEndpoints"] = serde_json::json!([origin]);
        pin["fingerprint"] = format!("ed25519-sha256:{}", "0".repeat(64)).into();
    }
    fs::write(pin_dir.join("pins-v1.json"), pins.to_string()).unwrap();
    let bad = AsyncMutex::new(Sessions::open(pin_dir).unwrap());
    assert!(matches!(
        local.start_and_pair(&bad, &p.id, None).await,
        Err(HostError::FingerprintMismatch)
    ));

    // Unconfirmed shutdown failure (active.json preserved with phase=shutdown_unconfirmed) must NEVER report stopped
    // during stop OR on subsequent probe/plan_start calls.
    fs::write(home.join("fail-shutdown"), "1").unwrap();
    assert!(matches!(local.stop(&p.id).await, Err(HostError::Transport)));
    assert!(home.join("custom-data/pair-control/active.json").exists());
    let after_fail_probe = local.supervisor.probe(&p).await.unwrap();
    assert_eq!(after_fail_probe.state, "blocked_unconfirmed_shutdown");
    let after_fail_plan = local.plan_start(&sessions, &p.id, None).await.unwrap();
    assert!(matches!(
        after_fail_plan,
        StartPlan::ImmediateReject {
            reason: HostError::MaintenanceBlocked,
            ..
        }
    ));
    assert!(matches!(
        local
            .execute_start(&sessions, &p.id, &after_fail_plan)
            .await,
        Err(HostError::MaintenanceBlocked)
    ));
    fs::remove_file(home.join("fail-shutdown")).unwrap();
    fs::remove_file(home.join("custom-data/pair-control/active.json")).unwrap();
}

#[tokio::test]
async fn spawn_rejects_racing_external_daemon_with_different_pid() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("race-home");
    fs::create_dir_all(home.join("custom-data")).unwrap();
    #[cfg(windows)]
    {
        let script="$p=$env:PAKKA_TEST_PRIVATE; $me=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; $acl=[System.Security.AccessControl.DirectorySecurity]::new(); $acl.SetOwner($me); $acl.SetAccessRuleProtection($true,$false); foreach($sid in @($me,[System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}; Set-Acl -LiteralPath $p -AclObject $acl";
        assert!(std::process::Command::new("pwsh")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("PAKKA_TEST_PRIVATE", &home)
            .status()
            .unwrap()
            .success());
    }
    fs::write(
        home.join("maintenance-target.json"),
        serde_json::json!({ "version": 1, "dataDir": home.join("custom-data") }).to_string(),
    )
    .unwrap();
    fs::write(
        home.join("launch.json"),
        serde_json::json!({ "version": 1, "config": { "kind": "local", "cwd": dir.path() } })
            .to_string(),
    )
    .unwrap();
    let slow_entry = home.join("slow-entry.mjs");
    fs::write(&slow_entry, "setTimeout(() => {}, 5000);\n").unwrap();
    let slow_digest = format!("{:x}", Sha256::digest(fs::read(&slow_entry).unwrap()));
    fs::write(
        home.join("active-release.json"),
        serde_json::json!({
            "schema": 2,
            "id": "slow-test-release",
            "entry": slow_entry,
            "sha256": slow_digest
        })
        .to_string(),
    )
    .unwrap();

    let daemon_entry = home.join("daemon.mjs");
    fs::write(&daemon_entry, include_str!("tests/daemon.mjs")).unwrap();

    let local = LocalState::open(dir.path().join("local"), vec![]).unwrap();
    let p = local
        .registry
        .lock()
        .save_profile(None, "Race".into(), home.to_string_lossy().into())
        .unwrap();
    let sessions = AsyncMutex::new(Sessions::open(dir.path().join("vault")).unwrap());
    let plan = local.plan_start(&sessions, &p.id, None).await.unwrap();
    assert!(matches!(plan, StartPlan::ConfirmSpawn { .. }));

    // Launch an external daemon (different PID) in the exact same pakka_home while ConfirmSpawn waits for its child.
    let node_path = inspect_env(local.registry.lock().config())
        .await
        .resolved_node_path
        .expect("node binary must be available for test");
    let home_for_racer = home.clone();
    let racer = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        tokio::process::Command::new(node_path)
            .arg(daemon_entry)
            .arg("--no-open")
            .env("PAKKA_HOME", &home_for_racer)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap()
    });

    let outcome = local.execute_start(&sessions, &p.id, &plan).await;
    let mut racer_child = racer.await.unwrap();
    assert!(
        matches!(outcome, Err(HostError::LocalStateChanged)),
        "racing external daemon must be rejected with LocalStateChanged"
    );
    // Clean up the racing external daemon via graceful stop (and force kill fallback).
    let _ = local.stop(&p.id).await;
    let _ = racer_child.kill().await;
    let _ = racer_child.wait().await;
}
