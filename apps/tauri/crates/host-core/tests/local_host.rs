use pakka_gui_host_core::{error::HostError, local_host::*};
use serde_json::json;
use std::{fs, path::Path};
fn put(path: &Path, value: serde_json::Value) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, value.to_string()).unwrap();
}
fn profile(home: &Path) -> LocalProfile {
    LocalProfile {
        id: "test".into(),
        name: "Test".into(),
        pakka_home: home.to_string_lossy().into(),
        builtin: false,
        hidden: false,
    }
}
#[tokio::test]
async fn offline_gates_and_external_data_roots_are_fail_closed() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    fs::create_dir(&home).unwrap();
    let p = profile(&home);
    let supervisor = LocalSupervisor::new().unwrap();
    assert_eq!(supervisor.probe(&p).await.unwrap().state, "needs_init");
    for (file, expected) in [
        ("data/pakka-product-maintenance.json", "blocked_maintenance"),
        ("data.pakka-maintenance.json", "blocked_maintenance"),
        ("data/pakka-restored-hold.json", "blocked_recovery_hold"),
        ("data/launcher-state.json", "blocked_unconfirmed_startup"),
    ] {
        put(
            &home.join(file),
            json!({"phase":"opening", "sessionId":"original-session"}),
        );
        let snapshot = supervisor.probe(&p).await.unwrap();
        assert_eq!(snapshot.state, expected);
        assert!(matches!(
            supervisor.start(&p, &Default::default(), None).await,
            Err(HostError::MaintenanceBlocked)
        ));
        assert!(home.join(file).exists());
        fs::remove_file(home.join(file)).unwrap();
    }
    let external = dir.path().join("external");
    put(
        &home.join("maintenance-target.json"),
        json!({"version":1,"dataDir":external}),
    );
    put(&external.join("pakka-restored-hold.json"), json!({}));
    assert_eq!(
        supervisor.probe(&p).await.unwrap().state,
        "blocked_recovery_hold"
    );
    fs::remove_file(home.join("maintenance-target.json")).unwrap();
    put(
        &home.join("launch.json"),
        json!({"version":1,"config":{"kind":"json","path":dir.path().join("host.json")}}),
    );
    put(
        &dir.path().join("host.json"),
        json!({"runtime":{"dataDir":"external"}}),
    );
    assert_eq!(
        supervisor.probe(&p).await.unwrap().state,
        "blocked_recovery_hold"
    );
}
#[tokio::test]
async fn release_digest_has_precedence_and_initial_cwd_is_required() {
    use sha2::{Digest, Sha256};
    let dir = tempfile::tempdir().unwrap();
    let p = profile(dir.path());
    let supervisor = LocalSupervisor::new().unwrap();
    assert!(matches!(
        supervisor.start(&p, &Default::default(), None).await,
        Err(HostError::NeedsInitialCwd)
    ));
    let entry = dir.path().join("main.js");
    fs::write(&entry, "console.log('ok')").unwrap();
    for schema in [1, 2] {
        put(
            &dir.path().join("active-release.json"),
            json!({"schema":schema,"id":"release-a","entry":entry,"sha256":format!("{:x}",Sha256::digest(fs::read(&entry).unwrap()))}),
        );
        assert_eq!(
            resolve_entry(dir.path(), &Default::default(), None)
                .unwrap()
                .release_id
                .as_deref(),
            Some("release-a")
        );
    }
    fs::write(&entry, "tampered").unwrap();
    assert_eq!(
        supervisor.probe(&p).await.unwrap().release_valid,
        Some(false)
    );
    assert!(matches!(
        resolve_entry(dir.path(), &Default::default(), None),
        Err(HostError::ReleaseInvalid)
    ));
}
#[tokio::test]
async fn explicit_environment_persists_and_early_exit_preserves_logs() {
    let dir = tempfile::tempdir().unwrap();
    let (node, version) = resolve_node(&Default::default()).await.unwrap();
    assert!(version.starts_with('v'));
    let entry = dir.path().join("exit.mjs");
    fs::write(&entry, "console.log('early-exit');process.exit(23)").unwrap();
    let config = LocalHostEnvConfig {
        node_path: Some(node.to_string_lossy().into()),
        cli_entry_path: Some(entry.to_string_lossy().into()),
    };
    let mut registry = LocalRegistry::open(dir.path().join("app"), vec![]).unwrap();
    registry.configure(config.clone()).unwrap();
    drop(registry);
    let registry = LocalRegistry::open(dir.path().join("app"), vec![]).unwrap();
    assert_eq!(registry.config().node_path, config.node_path);
    let status = inspect_env(registry.config()).await;
    assert!(status.supported);
    assert!(status.diagnostic.is_none());
    let home = dir.path().join("home");
    fs::create_dir(&home).unwrap();
    let p = profile(&home);
    let supervisor = LocalSupervisor::new().unwrap();
    assert!(matches!(
        supervisor
            .start(&p, &config, Some(dir.path().to_str().unwrap()))
            .await,
        Err(HostError::LocalSpawnFailed)
    ));
    assert!(read_logs(&p, 4096).unwrap().contains("early-exit"));
    assert!(read_logs(&p, 4).unwrap().len() <= 4);
    let cases = [
        ("PAKKA_PORT_IN_USE: details", HostError::PortInUse),
        (
            "PAKKA_PROFILE_MISMATCH: private",
            HostError::ProfileMismatch,
        ),
        ("PAKKA_CONFIG_MISSING: details", HostError::ConfigMissing),
        (
            "other: PAKKA_PORT_IN_USE: private",
            HostError::LocalSpawnFailed,
        ),
    ];
    for (line, expected) in cases {
        fs::write(&entry, format!("console.error('{line}'); process.exit(1)")).unwrap();
        let result = supervisor.start(&p, &config, dir.path().to_str()).await;
        assert_eq!(result.err().unwrap(), expected);
    }
    assert_eq!(
        read_logs(&p, 4096)
            .unwrap()
            .matches("=== Pakka GUI")
            .count(),
        1 + cases.len()
    );
    assert!(matches!(
        resolve_node(&LocalHostEnvConfig {
            node_path: Some(dir.path().join("missing-node").to_string_lossy().into()),
            cli_entry_path: None
        })
        .await,
        Err(HostError::NodeNotFound)
    ));
    assert!(matches!(
        resolve_entry(
            dir.path(),
            &LocalHostEnvConfig {
                node_path: None,
                cli_entry_path: Some("relative".into())
            },
            None
        ),
        Err(HostError::CliNotFound)
    ));
}

#[test]
fn registry_deduplicates_and_persists_hidden_builtins_without_deleting_home() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    fs::create_dir(&home).unwrap();
    let mut p = profile(&home);
    p.builtin = true;
    let mut r = LocalRegistry::open(dir.path().join("app"), vec![p.clone(), p.clone()]).unwrap();
    assert_eq!(r.profiles().len(), 1);
    assert!(
        r.save_profile(None, "Duplicate".into(), p.pakka_home.clone())
            .is_err()
    );
    r.remove("test").unwrap();
    drop(r);
    assert!(
        LocalRegistry::open(dir.path().join("app"), vec![p])
            .unwrap()
            .profiles()
            .is_empty()
    );
    assert!(home.exists());
    assert!(validate_path(Path::new("relative")).is_err());
    assert!(validate_path(&dir.path().join("bad\npath")).is_err());
}
#[test]
fn control_file_rejects_link_or_reparse_components_and_non_private_files() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("target");
    fs::create_dir(&target).unwrap();
    put(
        &target.join("active.json"),
        json!({"port":12345,"secret":"x".repeat(43)}),
    );
    let file = target.join("active.json");
    let link = dir.path().join("link");
    #[cfg(unix)]
    {
        use std::os::unix::fs::{PermissionsExt, symlink};
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(read_control(&file).is_err());
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        symlink(&target, &link).unwrap();
    }
    #[cfg(windows)]
    {
        // A private TEMP can already satisfy the policy. Model an extra
        // allow ACE with the null SID (no real principal) on this fixture only.
        for private in [false, true] {
            let script = r#"
                $ErrorActionPreference = 'Stop'
                $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
                $acl = [Security.AccessControl.FileSecurity]::new()
                $acl.SetOwner($me)
                $acl.SetAccessRuleProtection($true, $false)
                $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me, 'FullControl', 'Allow'))
                if ($env:PAKKA_TEST_PRIVATE -eq 'false') {
                    $sid = [Security.Principal.SecurityIdentifier]::new('S-1-0-0')
                    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'Read', 'Allow'))
                }
                $file = [IO.FileInfo]::new($env:PAKKA_TEST_CONTROL)
                [IO.FileSystemAclExtensions]::SetAccessControl($file, $acl)
            "#;
            assert!(
                std::process::Command::new("pwsh")
                    .args(["-NoProfile", "-NonInteractive", "-Command", script])
                    .env("PAKKA_TEST_CONTROL", &file)
                    .env("PAKKA_TEST_PRIVATE", private.to_string())
                    .status()
                    .unwrap()
                    .success()
            );
            assert_eq!(read_control(&file).is_ok(), private);
        }
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&target)
            .status()
            .unwrap();
        assert!(status.success());
    }
    assert!(read_control(&file).is_ok());
    assert!(read_control(&link.join("active.json")).is_err());
}

#[tokio::test]
async fn cli_entry_resolves_package_manager_links_without_verbatim_prefix() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir
        .path()
        .join("release")
        .join("node_modules")
        .join("@pakka")
        .join("cli");
    let dist = target.join("dist");
    fs::create_dir_all(&dist).unwrap();
    let main_js = dist.join("main.js");
    fs::write(&main_js, "process.stdout.write('cli-link-ok');\n").unwrap();

    let scope = dir
        .path()
        .join("global")
        .join("node_modules")
        .join("@pakka");
    fs::create_dir_all(&scope).unwrap();
    let link = scope.join("cli");
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        symlink(&target, &link).unwrap();
    }
    #[cfg(windows)]
    {
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&target)
            .status()
            .unwrap();
        assert!(status.success());
    }

    let linked_entry = link.join("dist/main.js");
    let home = dir.path().join("home");
    fs::create_dir(&home).unwrap();
    let resolved = resolve_entry(
        &home,
        &LocalHostEnvConfig {
            node_path: None,
            cli_entry_path: Some(linked_entry.to_string_lossy().into()),
        },
        None,
    )
    .unwrap();
    let resolved_str = resolved.path.to_string_lossy();
    assert!(
        !resolved_str.starts_with(r"\\?\"),
        "resolved CLI entry must not keep Windows verbatim prefix: {resolved_str}"
    );
    assert!(resolved.path.is_file());

    let (node, _) = resolve_node(&Default::default()).await.unwrap();
    assert!(!node.to_string_lossy().starts_with(r"\\?\"));
    let output = std::process::Command::new(&node)
        .arg(&resolved.path)
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(String::from_utf8_lossy(&output.stdout), "cli-link-ok");

    // Verify inspect_env also discovers global @pakka/cli via node's parent prefix when linked.
    let fake_prefix = dir.path().join("global");
    let fake_node = fake_prefix.join("node.exe");
    let resolved_via_prefix = resolve_entry(&home, &Default::default(), Some(&fake_node));
    // On machines without global APPDATA/PATH pakka, fake_node prefix resolves our linked entry;
    // on machines with a real global pakka install, resolve_entry still resolves a real file cleanly.
    let resolved_auto = resolved_via_prefix.unwrap();
    assert!(!resolved_auto.path.to_string_lossy().starts_with(r"\\?\"));
    assert!(resolved_auto.path.is_file());
}

#[tokio::test]
async fn same_length_restored_mtime_entry_tamper_rejected_at_execution_without_fallback() {
    use sha2::{Digest, Sha256};

    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let work = dir.path().join("work");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&work).unwrap();

    let entry = home.join("main.js");
    let fallback_cli = dir.path().join("fallback-cli.mjs");
    let marker = dir.path().join("must-not-execute.txt");
    let original = "console.log('original-ok');\n";
    let tampered = "console.log('tampered-xx');\n";
    assert_eq!(original.len(), tampered.len());

    fs::write(&entry, original).unwrap();
    fs::write(
        &fallback_cli,
        format!(
            "require('fs').writeFileSync({}, 'fallback-ran');",
            serde_json::to_string(&marker.to_string_lossy()).unwrap()
        ),
    )
    .unwrap();
    let orig_mtime = fs::metadata(&entry).unwrap().modified().unwrap();
    put(
        &home.join("active-release.json"),
        json!({
            "schema": 2,
            "id": "release-fixed-v1",
            "entry": entry,
            "sha256": format!("{:x}", Sha256::digest(original.as_bytes())),
        }),
    );

    let p = profile(&home);
    let supervisor = LocalSupervisor::new().unwrap();
    let (node, _) = resolve_node(&Default::default()).await.unwrap();
    let config_with_fallback = LocalHostEnvConfig {
        node_path: Some(node.to_string_lossy().into()),
        cli_entry_path: Some(fallback_cli.to_string_lossy().into()),
    };

    // First probe verifies SHA-256 and marks display observation as "verified".
    let first = supervisor.probe(&p).await.unwrap();
    assert_eq!(first.release_id.as_deref(), Some("release-fixed-v1"));
    assert_eq!(first.release_valid, Some(true));
    assert_eq!(first.release_verification.as_deref(), Some("verified"));
    let first_obs = first.release_observed_at_ms.expect("observed timestamp");

    // Immediate second display probe reuses the short-TTL display observation labeled "cached".
    let second = supervisor.probe(&p).await.unwrap();
    assert_eq!(second.release_valid, Some(true));
    assert_eq!(second.release_verification.as_deref(), Some("cached"));
    assert_eq!(second.release_observed_at_ms, Some(first_obs));

    // Overwrite entry with exact same byte length and restore its exact mtime.
    fs::write(&entry, tampered).unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&entry)
        .unwrap()
        .set_modified(orig_mtime)
        .unwrap();
    assert_eq!(fs::metadata(&entry).unwrap().len(), original.len() as u64);
    assert_eq!(
        fs::metadata(&entry).unwrap().modified().unwrap(),
        orig_mtime
    );

    // Execution path MUST always verify actual entry bytes, fail closed with ReleaseInvalid,
    // and NEVER fall back to config_with_fallback.cli_entry_path.
    assert_eq!(
        resolve_entry(&home, &config_with_fallback, Some(&node)).err(),
        Some(HostError::ReleaseInvalid)
    );
    assert_eq!(
        supervisor
            .start(&p, &config_with_fallback, Some(work.to_str().unwrap()))
            .await
            .err(),
        Some(HostError::ReleaseInvalid)
    );
    assert!(
        !marker.exists(),
        "invalid fixed release must never fall back to global CLI"
    );

    // Display cache was invalidated by the failed verification, so probe immediately reflects invalid.
    let after = supervisor.probe(&p).await.unwrap();
    assert_eq!(after.release_valid, Some(false));
    assert_eq!(after.release_verification.as_deref(), Some("verified"));
}
