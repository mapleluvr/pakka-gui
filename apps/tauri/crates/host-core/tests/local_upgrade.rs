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
    fs::write(&entry, format!("import fs from 'node:fs'; if(process.argv.includes('--confirm')) {{ fs.writeFileSync({},'effect'); console.log(JSON.stringify({{status:'activated',releaseId:'a'.repeat(64),sessionId:'{session}',version:'0.1.0'}})); }} else console.log(fs.readFileSync({},'utf8'));",serde_json::to_string(&effect).unwrap(),serde_json::to_string(&result).unwrap())).unwrap();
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
    let plan = preview_upgrade(&profile, &config, &manifest).await.unwrap();
    assert_eq!(plan.preview.session_id, session);
    fs::write(&result, serde_json::json!({"operation":"upgrade","supportsBoundRelease":true,"releaseId":"b".repeat(64),"version":"0.1.0","sessionId":session,"requiresConfirmation":session}).to_string()).unwrap();
    assert!(execute_upgrade(&profile, &config, &plan).await.is_err());
    assert!(!effect.exists());
}
