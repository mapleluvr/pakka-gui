use pakka_gui_host_core::local_host::*;
use std::fs;

#[tokio::test]
async fn upgrade_preview_binds_manifest_session_and_rejects_changed_preview_before_effect() {
    let root = tempfile::tempdir().unwrap();
    let home = root.path().join("home");
    fs::create_dir(&home).unwrap();
    let manifest = root.path().join("release.json");
    fs::write(&manifest, "{}").unwrap();
    let entry = root.path().join("cli.mjs");
    let result = root.path().join("preview.json");
    let effect = root.path().join("effect");
    let session = "11111111-1111-4111-8111-111111111111";
    fs::write(&result, serde_json::json!({"operation":"upgrade","supportsBoundRelease":true,"releaseId":"a".repeat(64),"version":"0.1.0","sessionId":session,"requiresConfirmation":session}).to_string()).unwrap();
    let report = root.path().join("profiles.json");
    let compatible = serde_json::json!({
        "reopenProtocol":1,"releaseId":"a".repeat(64),"sessionId":session,
        "status":"compatible","binding":"d".repeat(64),
        "sessions":[{"sessionId":session,"reopen":"compatible"}]
    });
    let write_report = |profiles: &serde_json::Value| {
        fs::write(&report, serde_json::json!({
        "status":"preflight","releaseId":"a".repeat(64),"sessionId":session,"profiles":profiles
    }).to_string()).unwrap()
    };
    write_report(&compatible);
    fs::write(&entry, format!(r#"
        import fs from 'node:fs';
        if (process.argv.includes('--confirm')) {{
            fs.writeFileSync({effect},'effect');
            console.log(JSON.stringify({{status:'activated',releaseId:'a'.repeat(64),sessionId:'{session}',version:'0.1.0'}}));
        }} else if(process.argv.includes('--preflight')) {{
            if(process.argv.at(-2)!=='--release-id' || process.argv.at(-1)!=='a'.repeat(64)) process.exit(2);
            console.log(fs.readFileSync({report},'utf8'));
        }} else console.log(fs.readFileSync({result},'utf8'));"#,
        effect=serde_json::to_string(&effect).unwrap(),
        result=serde_json::to_string(&result).unwrap(),
        report=serde_json::to_string(&report).unwrap())).unwrap();
    let config = LocalHostEnvConfig {
        node_path: None,
        cli_entry_path: Some(entry.to_string_lossy().into()),
    };
    let profile = LocalProfile {
        id: "test".into(),
        name: "test".into(),
        pakka_home: home.to_string_lossy().into(),
        builtin: false,
        hidden: false,
    };
    let legacy = root.path().join("legacy.mjs");
    fs::write(&legacy, "console.log('{}')").unwrap();
    use sha2::{Digest, Sha256};
    fs::write(home.join("active-release.json"), serde_json::json!({"schema":1,"id":"legacy","entry":legacy,"sha256":format!("{:x}", Sha256::digest(fs::read(&legacy).unwrap()))}).to_string()).unwrap();
    // A legacy CLI can verify bytes, but cannot confirm original Session access.
    assert!(preview_upgrade(&profile, &config, &manifest).await.is_err());
    let mut bound: serde_json::Value = serde_json::from_slice(&fs::read(&result).unwrap()).unwrap();
    bound["reopenProtocol"] = 1.into();
    fs::write(&result, bound.to_string()).unwrap();
    for state in ["blocked", "approval-required", "unknown"] {
        let mut refusal = compatible.clone();
        refusal["status"] = state.into();
        write_report(&refusal);
        assert!(preview_upgrade(&profile, &config, &manifest).await.is_err());
    }
    for key in ["sessionId", "releaseId", "binding", "sessions"] {
        let mut mismatch = compatible.clone();
        mismatch[key] = serde_json::Value::Null;
        write_report(&mismatch);
        assert!(preview_upgrade(&profile, &config, &manifest).await.is_err());
    }
    let mut child = compatible.clone();
    child["sessions"][0]["reopen"] = "approval-required".into();
    write_report(&child);
    assert!(preview_upgrade(&profile, &config, &manifest).await.is_err());
    write_report(&compatible);
    let plan = preview_upgrade(&profile, &config, &manifest).await.unwrap();
    let mut stale = compatible.clone();
    stale["binding"] = "f".repeat(64).into();
    write_report(&stale);
    assert!(execute_upgrade(&profile, &config, &plan).await.is_err());
    assert!(!effect.exists());
    write_report(&compatible);
    assert_eq!(plan.preview.session_id, session);
    fs::write(&result, serde_json::json!({"operation":"upgrade","supportsBoundRelease":true,"reopenProtocol":1,"releaseId":"b".repeat(64),"version":"0.1.0","sessionId":session,"requiresConfirmation":session}).to_string()).unwrap();
    assert!(execute_upgrade(&profile, &config, &plan).await.is_err());
    assert!(!effect.exists());
}
