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
    assert!(r
        .save_profile(None, "Duplicate".into(), p.pakka_home.clone())
        .is_err());
    r.remove("test").unwrap();
    drop(r);
    assert!(LocalRegistry::open(dir.path().join("app"), vec![p])
        .unwrap()
        .profiles()
        .is_empty());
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
    assert!(read_control(&target.join("active.json")).is_err());
    let link = dir.path().join("link");
    #[cfg(unix)]
    {
        use std::os::unix::fs::{symlink, PermissionsExt};
        assert!(read_control(&target.join("active.json")).is_err());
        fs::set_permissions(
            target.join("active.json"),
            fs::Permissions::from_mode(0o600),
        )
        .unwrap();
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
    assert!(read_control(&link.join("active.json")).is_err());
}
