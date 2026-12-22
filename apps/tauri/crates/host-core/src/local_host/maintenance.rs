//! Fixed-release CLI adapter. Core backup/health/publication remain owned by Pakka.
use super::*;
use sha2::{Digest, Sha256};
mod writer;
pub use writer::{WriterPlan, WriterTarget};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpgradePreview {
    pub release_id: String,
    pub version: String,
    pub session_id: String,
}
#[derive(Clone)]
pub struct UpgradePlan {
    pub preview: UpgradePreview,
    pub pakka_home: String,
    manifest: PathBuf,
    node: PathBuf,
    entry: PathBuf,
    entry_digest: [u8; 32],
    binding: String,
}
fn digest(path: &Path) -> Result<[u8; 32]> {
    Ok(Sha256::digest(bytes(path, 64 * 1024 * 1024)?).into())
}
async fn cli(home: &Path, node: &Path, entry: &Path, args: &[&str]) -> Result<Value> {
    cli_selected(home, node, entry, args, None).await
}

async fn cli_selected(
    home: &Path,
    node: &Path,
    entry: &Path,
    args: &[&str],
    release: Option<&str>,
) -> Result<Value> {
    use tokio::io::AsyncReadExt;
    let mut command = tokio::process::Command::new(node);
    command
        .arg(entry)
        .args(args)
        .env("PAKKA_HOME", home)
        .env_remove("PAKKA_CONFIG")
        .env_remove("PAKKA_RELEASE_ID")
        .current_dir(home)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(id) = release {
        command.env("PAKKA_RELEASE_ID", id);
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command.spawn().map_err(|_| HostError::LocalSpawnFailed)?;
    // Detach on timeout: keep draining the owned child, never kill an unknown upgrade.
    // Only the bounded JSON response enters memory; arbitrary stderr is not published.
    let job = tokio::spawn(async move {
        let mut stdout = child.stdout.take().ok_or(HostError::Transport)?;
        let mut buffer = [0u8; 4096];
        let mut output = Vec::new();
        let mut oversized = false;
        loop {
            let count = stdout
                .read(&mut buffer)
                .await
                .map_err(|_| HostError::Transport)?;
            if count == 0 {
                break;
            }
            if output.len() + count <= 131072 {
                output.extend_from_slice(&buffer[..count]);
            } else {
                oversized = true;
            }
        }
        let status = child.wait().await.map_err(|_| HostError::Transport)?;
        if oversized || !status.success() {
            return Err(HostError::Transport);
        }
        serde_json::from_slice(&output).map_err(|_| HostError::Transport)
    });
    // The candidate may need the Runtime's entire ten-minute installation window.
    let timeout = if args.starts_with(&["upgrade", "--preflight"]) {
        780
    } else {
        180
    };
    tokio::time::timeout(Duration::from_secs(timeout), job)
        .await
        .map_err(|_| HostError::Transport)?
        .map_err(|_| HostError::Transport)?
}
pub async fn preview_upgrade(
    p: &LocalProfile,
    config: &LocalHostEnvConfig,
    manifest: &Path,
) -> Result<UpgradePlan> {
    validate_path(manifest)?;
    if !manifest.is_file() {
        return Err(HostError::InvalidInput);
    }
    let home = Path::new(&p.pakka_home);
    validate_path(home)?;
    let (node, _) = resolve_node(config).await?;
    let entry = resolve_maintenance_entry(home, config, Some(&node))?.path;
    let entry_digest = digest(&entry)?;
    let value = cli(
        home,
        &node,
        &entry,
        &[
            "upgrade",
            "--to",
            manifest.to_str().ok_or(HostError::InvalidInput)?,
        ],
    )
    .await?;
    if value["supportsBoundRelease"] != true || value["reopenProtocol"] != 1 {
        return Err(HostError::Unsupported);
    }
    let preview: UpgradePreview =
        serde_json::from_value(value.clone()).map_err(|_| HostError::InvalidInput)?;
    if value["operation"] != "upgrade"
        || value["requiresConfirmation"] != preview.session_id
        || preview.release_id.len() != 64
        || !preview
            .release_id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        || preview.session_id.len() != 36
        || !preview
            .session_id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() || b == b'-')
        || preview.version.is_empty()
        || preview.version.len() > 96
        || !preview
            .version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    {
        return Err(HostError::InvalidInput);
    }
    // Only the fixed candidate knows the effective grants of its own product assembly.
    // Keep its detailed report in the trusted CLI; the WebView only gets the offer.
    let report = cli(
        home,
        &node,
        &entry,
        &[
            "upgrade",
            "--preflight",
            manifest.to_str().ok_or(HostError::InvalidInput)?,
            "--release-id",
            &preview.release_id,
        ],
    )
    .await?;
    let profiles = &report["profiles"];
    if report["status"] != "preflight"
        || report["sessionId"] != preview.session_id
        || report["releaseId"] != preview.release_id
        || profiles["reopenProtocol"] != 1
        || profiles["sessionId"] != preview.session_id
        || profiles["releaseId"] != preview.release_id
    {
        return Err(HostError::InvalidInput);
    }
    if profiles["status"] != "compatible" {
        return Err(HostError::ProfileReviewRequired);
    }
    let binding = profiles["binding"]
        .as_str()
        .ok_or(HostError::InvalidInput)?;
    let sessions = profiles["sessions"]
        .as_array()
        .ok_or(HostError::InvalidInput)?;
    if binding.len() != 64
        || !binding.bytes().all(|b| b.is_ascii_hexdigit())
        || !sessions
            .iter()
            .any(|s| s["sessionId"] == preview.session_id)
        || sessions.iter().any(|s| {
            s["reopen"] != "compatible" || s["sessionId"].as_str().is_none_or(str::is_empty)
        })
    {
        return Err(HostError::InvalidInput);
    }
    if digest(&entry)? != entry_digest {
        return Err(HostError::LocalStateChanged);
    }
    Ok(UpgradePlan {
        preview,
        pakka_home: p.pakka_home.clone(),
        manifest: manifest.to_owned(),
        node,
        entry,
        entry_digest,
        binding: binding.to_owned(),
    })
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpgradeStatus {
    pub release_id: String,
    pub session_id: String,
    pub phase: String,
}
pub async fn upgrade_status(
    p: &LocalProfile,
    config: &LocalHostEnvConfig,
    release_id: &str,
    session_id: &str,
) -> Result<UpgradeStatus> {
    if release_id.len() != 64
        || !release_id.bytes().all(|b| b.is_ascii_hexdigit())
        || session_id.len() != 36
    {
        return Err(HostError::InvalidInput);
    }
    let home = Path::new(&p.pakka_home);
    let (node, _) = resolve_node(config).await?;
    let entry = resolve_maintenance_entry(home, config, Some(&node))?.path;
    let value = cli(home, &node, &entry, &["upgrade", "--status", release_id]).await?;
    let status: UpgradeStatus =
        serde_json::from_value(value.clone()).map_err(|_| HostError::Transport)?;
    if value["operation"] != "upgrade"
        || status.release_id != release_id
        || status.session_id != session_id
        || ![
            "unknown",
            "installed",
            "backed-up",
            "activated",
            "failed-held",
            "rolled-back",
        ]
        .contains(&status.phase.as_str())
    {
        return Err(HostError::Transport);
    }
    Ok(status)
}

/** Recheck the original offer before stopping the host, and again after stop. */
pub async fn recheck_upgrade(
    p: &LocalProfile,
    config: &LocalHostEnvConfig,
    plan: &UpgradePlan,
) -> Result<()> {
    if p.pakka_home != plan.pakka_home {
        return Err(HostError::LocalStateChanged);
    }
    let current = preview_upgrade(p, config, &plan.manifest).await?;
    if current.preview != plan.preview
        || current.entry != plan.entry
        || current.node != plan.node
        || current.entry_digest != plan.entry_digest
        || current.binding != plan.binding
    {
        return Err(HostError::LocalStateChanged);
    }
    Ok(())
}

/** Caller owns OS approval and graceful stop. */
pub async fn execute_upgrade(
    p: &LocalProfile,
    config: &LocalHostEnvConfig,
    plan: &UpgradePlan,
) -> Result<UpgradePreview> {
    recheck_upgrade(p, config, plan).await?;
    let value = cli(
        Path::new(&p.pakka_home),
        &plan.node,
        &plan.entry,
        &[
            "upgrade",
            "--to",
            plan.manifest.to_str().ok_or(HostError::InvalidInput)?,
            "--confirm",
            &plan.preview.session_id,
            "--release-id",
            &plan.preview.release_id,
        ],
    )
    .await?;
    if value["status"] != "activated"
        || value["sessionId"] != plan.preview.session_id
        || value["releaseId"] != plan.preview.release_id
    {
        return Err(HostError::Transport);
    }
    Ok(plan.preview.clone())
}
