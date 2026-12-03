use super::*;
use sha2::{Digest, Sha256};
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalHostEnvStatus {
    pub supported: bool,
    pub config: LocalHostEnvConfig,
    pub resolved_node_path: Option<String>,
    pub node_version: Option<String>,
    pub resolved_global_cli_path: Option<String>,
    pub diagnostic: Option<String>,
}
pub struct ResolvedEntry {
    pub path: PathBuf,
    pub release_id: Option<String>,
}
pub(super) fn active_release(home: &Path) -> Result<ResolvedEntry> {
    let check = || -> Result<ResolvedEntry> {
        let v = json(&home.join("active-release.json"))?;
        if !matches!(v["schema"].as_u64(), Some(1 | 2)) {
            return Err(HostError::ReleaseInvalid);
        }
        let id = v["id"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(char::is_control))
            .ok_or(HostError::ReleaseInvalid)?;
        let entry = PathBuf::from(v["entry"].as_str().ok_or(HostError::ReleaseInvalid)?);
        let hash = v["sha256"].as_str().ok_or(HostError::ReleaseInvalid)?;
        validate_path(&entry)?;
        let mut file = File::open(&entry).map_err(|_| HostError::ReleaseInvalid)?;
        if !file
            .metadata()
            .map_err(|_| HostError::ReleaseInvalid)?
            .is_file()
        {
            return Err(HostError::ReleaseInvalid);
        }
        let mut digest = Sha256::new();
        std::io::copy(&mut file, &mut digest).map_err(|_| HostError::ReleaseInvalid)?;
        if hash != format!("{:x}", digest.finalize()) {
            return Err(HostError::ReleaseInvalid);
        }
        Ok(ResolvedEntry {
            path: entry,
            release_id: Some(id.into()),
        })
    };
    check().map_err(|_| HostError::ReleaseInvalid)
}
fn plain_file(path: &Path) -> bool {
    validate_path(path).is_ok() && path.is_file()
}
fn global_entry(node: Option<&Path>) -> Option<PathBuf> {
    let mut candidates = vec![];
    if let Some(dir) = std::env::var_os("APPDATA") {
        candidates.push(PathBuf::from(dir).join("npm/node_modules/@pakka/cli/dist/main.js"));
    }
    if let Some(dir) = std::env::var_os("NPM_CONFIG_PREFIX") {
        let dir = PathBuf::from(dir);
        candidates.push(dir.join("node_modules/@pakka/cli/dist/main.js"));
        candidates.push(dir.join("lib/node_modules/@pakka/cli/dist/main.js"));
    }
    if let Some(dir) = node.and_then(Path::parent) {
        candidates.push(dir.join("node_modules/@pakka/cli/dist/main.js"));
        if let Some(prefix) = dir.parent() {
            candidates.push(prefix.join("lib/node_modules/@pakka/cli/dist/main.js"));
        }
    }
    candidates.into_iter().find(|p| plain_file(p))
}
pub fn resolve_entry(
    home: &Path,
    config: &LocalHostEnvConfig,
    node: Option<&Path>,
) -> Result<ResolvedEntry> {
    if exists(&home.join("active-release.json")) {
        return active_release(home);
    }
    let path = if let Some(path) = &config.cli_entry_path {
        let path = PathBuf::from(path);
        if !plain_file(&path) {
            return Err(HostError::CliNotFound);
        }
        path
    } else {
        global_entry(node).ok_or(HostError::CliNotFound)?
    };
    Ok(ResolvedEntry {
        path,
        release_id: None,
    })
}
pub async fn resolve_node(config: &LocalHostEnvConfig) -> Result<(PathBuf, String)> {
    let mut paths = vec![];
    if let Some(p) = &config.node_path {
        validate_path(Path::new(p)).map_err(|_| HostError::NodeNotFound)?;
        paths.push(PathBuf::from(p));
    } else {
        if let Some(path) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path) {
                paths.push(dir.join(if cfg!(windows) { "node.exe" } else { "node" }));
            }
        }
        paths.extend([
            PathBuf::from("C:/Program Files/nodejs/node.exe"),
            PathBuf::from("/usr/local/bin/node"),
            PathBuf::from("/opt/homebrew/bin/node"),
        ]);
        if let Some(p) = std::env::var_os("LOCALAPPDATA") {
            paths.push(PathBuf::from(p).join("Programs/nodejs/node.exe"));
        }
    }
    for path in paths {
        // System package managers commonly use symlinks for Node; resolve those to the actual executable.
        let path = match fs::canonicalize(&path) {
            Ok(p) => p,
            Err(_) => continue,
        };
        if !plain_file(&path) {
            continue;
        }
        let mut cmd = tokio::process::Command::new(&path);
        cmd.arg("--version")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let output = match tokio::time::timeout(Duration::from_secs(5), cmd.output()).await {
            Ok(Ok(o)) if o.status.success() => o,
            _ => continue,
        };
        let version = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if version.starts_with('v')
            && version.len() < 64
            && version[1..].split('.').count() == 3
            && version[1..]
                .split('.')
                .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        {
            return Ok((path, version));
        }
    }
    Err(HostError::NodeNotFound)
}
pub async fn inspect_env(config: LocalHostEnvConfig) -> LocalHostEnvStatus {
    let mut s = LocalHostEnvStatus {
        supported: true,
        config: config.clone(),
        resolved_node_path: None,
        node_version: None,
        resolved_global_cli_path: None,
        diagnostic: None,
    };
    match resolve_node(&config).await {
        Ok((node, version)) => {
            s.resolved_global_cli_path = match &config.cli_entry_path {
                Some(path) => Some(path).filter(|p| plain_file(Path::new(p))).cloned(),
                None => global_entry(Some(&node)).map(|p| p.to_string_lossy().into()),
            };
            s.resolved_node_path = Some(node.to_string_lossy().into());
            s.node_version = Some(version);
            if s.resolved_global_cli_path.is_none() {
                s.diagnostic = Some(HostError::CliNotFound.to_string());
            }
        }
        Err(e) => s.diagnostic = Some(e.to_string()),
    }
    s
}
