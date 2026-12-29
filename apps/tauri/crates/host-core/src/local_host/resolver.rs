use super::*;
use crate::error::now_ms;
use parking_lot::Mutex;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    ffi::OsString,
    sync::OnceLock,
    time::SystemTime,
};

type FileStamp = (Option<SystemTime>, u64);

const DISPLAY_CACHE_TTL_MS: u64 = 2_000;

fn file_stamp(path: &Path) -> Option<FileStamp> {
    fs::metadata(path)
        .ok()
        .filter(|m| m.is_file())
        .map(|m| (m.modified().ok(), m.len()))
}

struct DisplayReleaseObservation {
    json_stamp: FileStamp,
    entry_path: PathBuf,
    entry_stamp: FileStamp,
    release_id: String,
    observed_at_ms: u64,
}

struct CachedNode {
    config_node_path: Option<String>,
    env_path: Option<OsString>,
    path: PathBuf,
    stamp: FileStamp,
    version: String,
}

/// Display-only observation cache for UI profile polling. Never consulted on execution paths.
static RELEASE_DISPLAY_CACHE: OnceLock<Mutex<HashMap<PathBuf, DisplayReleaseObservation>>> =
    OnceLock::new();
static NODE_CACHE: OnceLock<Mutex<Option<CachedNode>>> = OnceLock::new();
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
pub(super) struct ReleaseDisplayStatus {
    pub release_id: String,
    pub verification: &'static str,
    pub observed_at_ms: u64,
}

/// Authoritative content verification of `active-release.json` and the declared entry file.
/// Always hashes the actual entry bytes (never reads the display cache).
/// Scope: validates `active-release.json`, entry path hygiene, and SHA-256 of the selected entry
/// file before execution; does not extend to sibling files or OS open-to-exec TOCTOU.
pub(super) fn active_release_verified(home: &Path) -> Result<ResolvedEntry> {
    let json_path = home.join("active-release.json");
    let check = || -> Result<ResolvedEntry> {
        let v = json(&json_path)?;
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
        let meta = file.metadata().map_err(|_| HostError::ReleaseInvalid)?;
        if !meta.is_file() {
            return Err(HostError::ReleaseInvalid);
        }
        let mut digest = Sha256::new();
        std::io::copy(&mut file, &mut digest).map_err(|_| HostError::ReleaseInvalid)?;
        if hash != format!("{:x}", digest.finalize()) {
            return Err(HostError::ReleaseInvalid);
        }
        if let Some(js) = file_stamp(&json_path) {
            let entry_stamp = (meta.modified().ok(), meta.len());
            let cache = RELEASE_DISPLAY_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
            let mut guard = cache.lock();
            if guard.len() >= 32 {
                guard.clear();
            }
            guard.insert(
                home.to_path_buf(),
                DisplayReleaseObservation {
                    json_stamp: js,
                    entry_path: entry.clone(),
                    entry_stamp,
                    release_id: id.into(),
                    observed_at_ms: now_ms(),
                },
            );
        }
        Ok(ResolvedEntry {
            path: entry,
            release_id: Some(id.into()),
        })
    };
    let result = check().map_err(|_| HostError::ReleaseInvalid);
    if result.is_err() {
        if let Some(cache) = RELEASE_DISPLAY_CACHE.get() {
            cache.lock().remove(home);
        }
    }
    result
}

/// Display-oriented status observation for UI profile snapshots.
/// May reuse a short-TTL observation when stamps match, explicitly labeled as `"cached"` with
/// its last verification timestamp; execution (`resolve_entry`) always re-verifies actual content.
pub(super) fn observe_active_release_display(home: &Path) -> Result<ReleaseDisplayStatus> {
    let json_path = home.join("active-release.json");
    let now = now_ms();
    if let Some(js) = file_stamp(&json_path) {
        let cache = RELEASE_DISPLAY_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        if let Some(cached) = cache.lock().get(home) {
            if cached.json_stamp == js
                && now.saturating_sub(cached.observed_at_ms) <= DISPLAY_CACHE_TTL_MS
                && file_stamp(&cached.entry_path) == Some(cached.entry_stamp)
            {
                return Ok(ReleaseDisplayStatus {
                    release_id: cached.release_id.clone(),
                    verification: "cached",
                    observed_at_ms: cached.observed_at_ms,
                });
            }
        }
    }
    let verified = active_release_verified(home)?;
    let observed_at_ms = RELEASE_DISPLAY_CACHE
        .get()
        .and_then(|c| c.lock().get(home).map(|o| o.observed_at_ms))
        .unwrap_or(now);
    Ok(ReleaseDisplayStatus {
        release_id: verified.release_id.ok_or(HostError::ReleaseInvalid)?,
        verification: "verified",
        observed_at_ms,
    })
}
fn clean_path_syntax(path: &Path) -> bool {
    path.is_absolute()
        && !path.to_string_lossy().chars().any(char::is_control)
        && !path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
}
fn strip_verbatim(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(s) = path.to_str() {
            if let Some(rest) = s.strip_prefix(r"\\?\") {
                if !rest.starts_with("UNC\\") && rest.len() >= 3 && rest.as_bytes()[1] == b':' {
                    return PathBuf::from(rest);
                }
            }
        }
    }
    path
}
fn plain_file(path: &Path) -> bool {
    validate_path(path).is_ok() && path.is_file()
}
fn canonical_plain_file(path: &Path) -> Option<PathBuf> {
    if !clean_path_syntax(path) {
        return None;
    }
    // Global npm installs (npm install -g / npm link / nvm / Homebrew) commonly use junctions or
    // symlinks; resolve them to the actual target file and strip Windows verbatim \\?\ prefixes
    // because Node.js fails on verbatim drive-letter entry paths.
    let resolved = strip_verbatim(fs::canonicalize(path).ok()?);
    if plain_file(&resolved) {
        Some(resolved)
    } else {
        None
    }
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
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            if dir.is_absolute() {
                candidates.push(dir.join("node_modules/@pakka/cli/dist/main.js"));
                if let Some(prefix) = dir.parent() {
                    candidates.push(prefix.join("lib/node_modules/@pakka/cli/dist/main.js"));
                }
            }
        }
    }
    let mut seen = HashSet::new();
    candidates
        .into_iter()
        .filter(|p| seen.insert(p.clone()))
        .find_map(|p| canonical_plain_file(&p))
}
pub fn resolve_entry(
    home: &Path,
    config: &LocalHostEnvConfig,
    node: Option<&Path>,
) -> Result<ResolvedEntry> {
    if exists(&home.join("active-release.json")) {
        return active_release_verified(home);
    }
    let path = if let Some(path) = &config.cli_entry_path {
        canonical_plain_file(Path::new(path)).ok_or(HostError::CliNotFound)?
    } else {
        global_entry(node).ok_or(HostError::CliNotFound)?
    };
    Ok(ResolvedEntry {
        path,
        release_id: None,
    })
}
/// Maintenance can use an explicitly approved newer CLI while the instance still selects an older release.
/// Normal Runtime startup retains active-release precedence in resolve_entry.
pub fn resolve_maintenance_entry(
    home: &Path,
    config: &LocalHostEnvConfig,
    node: Option<&Path>,
) -> Result<ResolvedEntry> {
    if let Some(path) = &config.cli_entry_path {
        return Ok(ResolvedEntry {
            path: canonical_plain_file(Path::new(path)).ok_or(HostError::CliNotFound)?,
            release_id: None,
        });
    }
    resolve_entry(home, config, node)
}

pub async fn resolve_node(config: &LocalHostEnvConfig) -> Result<(PathBuf, String)> {
    let env_path = if config.node_path.is_none() {
        std::env::var_os("PATH")
    } else {
        None
    };
    {
        let cache = NODE_CACHE.get_or_init(|| Mutex::new(None));
        if let Some(cached) = cache.lock().as_ref() {
            if cached.config_node_path == config.node_path
                && cached.env_path == env_path
                && canonical_plain_file(&cached.path).as_deref() == Some(cached.path.as_path())
                && file_stamp(&cached.path) == Some(cached.stamp)
            {
                return Ok((cached.path.clone(), cached.version.clone()));
            }
        }
    }
    let mut paths = vec![];
    if let Some(p) = &config.node_path {
        if !clean_path_syntax(Path::new(p)) {
            return Err(HostError::NodeNotFound);
        }
        paths.push(PathBuf::from(p));
    } else {
        if let Some(path) = &env_path {
            for dir in std::env::split_paths(path) {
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
        let Some(path) = canonical_plain_file(&path) else {
            continue;
        };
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
            if let Some(stamp) = file_stamp(&path) {
                let cache = NODE_CACHE.get_or_init(|| Mutex::new(None));
                *cache.lock() = Some(CachedNode {
                    config_node_path: config.node_path.clone(),
                    env_path,
                    path: path.clone(),
                    stamp,
                    version: version.clone(),
                });
            }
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
                Some(path) => {
                    canonical_plain_file(Path::new(path)).map(|p| p.to_string_lossy().into())
                }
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
