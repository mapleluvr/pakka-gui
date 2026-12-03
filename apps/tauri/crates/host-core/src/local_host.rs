//! Desktop supervisor. No SQLite access, recovery, credential IPC or process termination.
mod private;
mod registry;
mod resolver;
use crate::{
    error::{now_ms, HostError, Result},
    pairing::Pairing,
    tofu::{verify_ping_signature, GuiNodePingResponse},
};
pub use registry::*;
use reqwest::{redirect::Policy, Client, Method};
pub use resolver::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use zeroize::Zeroizing;

pub fn validate_path(path: &Path) -> Result<()> {
    if !path.is_absolute()
        || path.to_string_lossy().chars().any(char::is_control)
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(HostError::InvalidInput);
    }
    for component in path.ancestors() {
        match fs::symlink_metadata(component) {
            Ok(m) => {
                if m.file_type().is_symlink() {
                    return Err(HostError::InvalidInput);
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if m.file_attributes() & 0x400 != 0 {
                        return Err(HostError::InvalidInput);
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(HostError::InvalidInput),
        }
    }
    Ok(())
}
fn exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}
fn bytes(path: &Path, cap: u64) -> Result<Vec<u8>> {
    validate_path(path)?;
    let file = File::open(path).map_err(|_| HostError::InvalidInput)?;
    let meta = file.metadata().map_err(|_| HostError::InvalidInput)?;
    if !meta.is_file() || meta.len() > cap {
        return Err(HostError::InvalidInput);
    }
    let mut out = vec![];
    file.take(cap + 1)
        .read_to_end(&mut out)
        .map_err(|_| HostError::InvalidInput)?;
    if out.len() as u64 > cap {
        return Err(HostError::TooLarge);
    }
    Ok(out)
}
fn json(path: &Path) -> Result<Value> {
    serde_json::from_slice(&bytes(path, 131072)?).map_err(|_| HostError::InvalidInput)
}
fn string(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned)
}
fn port(v: &Value) -> Result<u16> {
    v["port"]
        .as_u64()
        .and_then(|p| u16::try_from(p).ok())
        .filter(|p| *p > 0)
        .ok_or(HostError::InvalidInput)
}

/// Deliberately neither Debug nor Serialize.
pub struct LocalControl {
    port: u16,
    secret: Zeroizing<String>,
}
pub fn read_control(path: &Path) -> Result<LocalControl> {
    validate_path(path)?;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = options.open(path).map_err(|_| HostError::InvalidInput)?;
    let meta = file.metadata().map_err(|_| HostError::InvalidInput)?;
    if !meta.is_file() || meta.len() > 16384 {
        return Err(HostError::InvalidInput);
    }
    private::verify_owner(&file)?;
    let mut raw = Zeroizing::new(Vec::new());
    file.take(16385)
        .read_to_end(&mut raw)
        .map_err(|_| HostError::InvalidInput)?;
    if raw.len() > 16384 {
        return Err(HostError::InvalidInput);
    }
    #[derive(Deserialize)]
    struct Record {
        port: u16,
        secret: String,
    }
    let record: Record = serde_json::from_slice(&raw).map_err(|_| HostError::InvalidInput)?;
    let secret = Zeroizing::new(record.secret);
    if record.port == 0 || secret.len() != 43 || !crate::pairing::token_chars(&secret) {
        return Err(HostError::InvalidInput);
    }
    Ok(LocalControl {
        port: record.port,
        secret,
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalProfileSnapshot {
    pub id: String,
    pub name: String,
    pub pakka_home: String,
    pub builtin: bool,
    pub state: String,
    pub configured_target: Option<String>,
    pub release_id: Option<String>,
    pub release_valid: Option<bool>,
    pub pid: Option<u32>,
    pub origin: Option<String>,
    pub node_id: Option<String>,
    pub fingerprint: Option<String>,
    pub session_id: Option<String>,
    pub can_graceful_stop: bool,
    pub blocker_detail: Option<String>,
    pub log_path: String,
}
pub struct StartedLocal {
    pub profile: LocalProfileSnapshot,
    pub action: &'static str,
}
#[derive(Clone)]
pub struct LocalSupervisor {
    client: Client,
}
impl LocalSupervisor {
    pub fn new() -> Result<Self> {
        Ok(Self {
            client: Client::builder()
                .no_proxy()
                .redirect(Policy::none())
                .retry(reqwest::retry::never())
                .timeout(Duration::from_secs(2))
                .build()
                .map_err(|_| HostError::Transport)?,
        })
    }
    async fn request(
        &self,
        endpoint: &str,
        route: &str,
        method: Method,
        control: Option<&LocalControl>,
    ) -> Result<(u16, Zeroizing<Vec<u8>>)> {
        let mut req = self
            .client
            .request(method.clone(), format!("{endpoint}/pakka-webui/{route}"));
        if let Some(c) = control {
            req = req.header("X-Pakka-Pair-Control", c.secret.as_str());
        }
        if method == Method::POST {
            req = req.header("content-type", "application/json").body("{}");
        }
        let mut res = req.send().await.map_err(|_| HostError::Transport)?;
        let status = res.status().as_u16();
        let mut out = Zeroizing::new(Vec::new());
        while let Some(chunk) = res.chunk().await.map_err(|_| HostError::Transport)? {
            if out.len() + chunk.len() > 65536 {
                return Err(HostError::TooLarge);
            }
            out.extend_from_slice(&chunk);
        }
        Ok((status, out))
    }
    async fn control_request(
        &self,
        c: &LocalControl,
        route: &str,
        method: Method,
    ) -> Result<(u16, Zeroizing<Vec<u8>>)> {
        self.request(
            &format!("http://127.0.0.1:{}", c.port),
            route,
            method,
            Some(c),
        )
        .await
    }
    pub async fn ping(&self, endpoint: &str) -> Result<GuiNodePingResponse> {
        let (status, body) = self.request(endpoint, "ping", Method::GET, None).await?;
        if status != 200 {
            return Err(HostError::Http(status));
        }
        let p = serde_json::from_slice(&body).map_err(|_| HostError::InvalidPing)?;
        verify_ping_signature(&p, None, now_ms())?;
        Ok(p)
    }
    async fn live(&self, root: &Path) -> Result<Option<LiveProbe>> {
        let active = root.join("pair-control/active.json");
        if exists(&active) {
            let c = read_control(&active)?;
            match self.control_request(&c, "local-status", Method::GET).await {
                Ok((200, body)) => {
                    let v: Value =
                        serde_json::from_slice(&body).map_err(|_| HostError::InvalidInput)?;
                    if v["phase"] == "stopping" {
                        let ep = v["origin"]
                            .as_str()
                            .and_then(|raw| loopback_origin(raw).ok());
                        return Ok(Some(LiveProbe::Stopping(v, ep)));
                    }
                    let ep = loopback_origin(v["origin"].as_str().ok_or(HostError::InvalidInput)?)?;
                    let p = self.ping(&ep).await?;
                    if v["nodeId"] != p.node_id || v["fingerprint"] != p.fingerprint {
                        return Err(HostError::FingerprintMismatch);
                    }
                    return Ok(Some(LiveProbe::Running(v, p, ep, true)));
                }
                Ok((403 | 404, _)) | Err(HostError::Transport) => {}
                Ok((503, _)) => return Ok(Some(LiveProbe::Opening(active))),
                Ok((status, _)) => return Err(HostError::Http(status)),
                Err(e) => return Err(e),
            }
        }
        let state = root.join("launcher-state.json");
        if exists(&state) {
            let v = json(&state)?;
            if let Ok(port_num) = port(&v) {
                for host in ["127.0.0.1", "[::1]", "localhost"] {
                    let ep = format!("http://{host}:{port_num}");
                    match self.ping(&ep).await {
                        Ok(p) => return Ok(Some(LiveProbe::Running(v, p, ep, false))),
                        Err(HostError::Transport | HostError::Http(_)) => {}
                        Err(e) => return Err(e),
                    }
                }
            }
        }
        Ok(None)
    }
    pub async fn probe(&self, p: &LocalProfile) -> Result<LocalProfileSnapshot> {
        let home = Path::new(&p.pakka_home);
        let mut s = LocalProfileSnapshot {
            id: p.id.clone(),
            name: p.name.clone(),
            pakka_home: p.pakka_home.clone(),
            builtin: p.builtin,
            state: "stopped".into(),
            configured_target: None,
            release_id: None,
            release_valid: None,
            pid: None,
            origin: None,
            node_id: None,
            fingerprint: None,
            session_id: None,
            can_graceful_stop: false,
            blocker_detail: None,
            log_path: home.join("logs/gui-host.log").to_string_lossy().into(),
        };
        if validate_path(home).is_err() || (exists(home) && !home.is_dir()) {
            s.state = "invalid_home".into();
            return Ok(s);
        }
        if exists(&home.join("active-release.json")) {
            match active_release(home) {
                Ok(e) => {
                    s.release_id = e.release_id;
                    s.release_valid = Some(true);
                }
                Err(_) => s.release_valid = Some(false),
            }
        }
        let roots = match data_roots(home) {
            Ok(r) => r,
            Err(_) => {
                s.state = "invalid_home".into();
                return Ok(s);
            }
        };
        if exists(&home.join("launch.json")) {
            let v = json(&home.join("launch.json"))?;
            s.configured_target =
                string(&v["config"], "cwd").or_else(|| string(&v["config"], "path"));
        }
        for root in &roots {
            match self.live(root).await? {
                Some(LiveProbe::Running(v, ping, ep, stop)) => {
                    s.state = "running".into();
                    s.origin = Some(ep);
                    s.node_id = Some(ping.node_id);
                    s.fingerprint = Some(ping.fingerprint);
                    s.pid = v["pid"].as_u64().and_then(|p| u32::try_from(p).ok());
                    s.session_id = string(&v, "sessionId");
                    s.can_graceful_stop = stop;
                    return Ok(s);
                }
                Some(LiveProbe::Opening(_)) => {
                    s.state = "opening".into();
                    s.can_graceful_stop = true;
                    return Ok(s);
                }
                Some(LiveProbe::Stopping(v, ep)) => {
                    s.state = "stopping".into();
                    s.origin = ep;
                    s.pid = v["pid"].as_u64().and_then(|p| u32::try_from(p).ok());
                    s.session_id = string(&v, "sessionId");
                    return Ok(s);
                }
                None => {}
            }
        }
        for root in &roots {
            let outer = root.with_file_name(format!(
                "{}.pakka-maintenance.json",
                root.file_name()
                    .ok_or(HostError::InvalidInput)?
                    .to_string_lossy()
            ));
            for (path, state) in [
                (outer, "blocked_maintenance"),
                (
                    root.join("pakka-product-maintenance.json"),
                    "blocked_maintenance",
                ),
                (
                    root.join("pakka-restored-hold.json"),
                    "blocked_recovery_hold",
                ),
            ] {
                if exists(&path) {
                    s.state = state.into();
                    s.blocker_detail = Some(path.to_string_lossy().into());
                    return Ok(s);
                }
            }
            let path = root.join("launcher-state.json");
            if exists(&path) {
                let v = json(&path)?;
                s.session_id = string(&v, "sessionId");
                if v["phase"] == "opening" {
                    s.state = "blocked_unconfirmed_startup".into();
                    s.blocker_detail = Some(format!(
                        "sessionId={}",
                        s.session_id.as_deref().unwrap_or("unknown")
                    ));
                    return Ok(s);
                }
            }
        }
        if !exists(&home.join("launch.json"))
            && !roots.iter().any(|r| exists(&r.join("launcher-state.json")))
        {
            s.state = "needs_init".into();
        }
        Ok(s)
    }
    pub async fn attach_running(
        &self,
        p: &LocalProfile,
        expected_origin: &str,
        expected_node_id: &str,
    ) -> Result<StartedLocal> {
        let s = self.probe(p).await?;
        if s.state == "running"
            && s.origin.as_deref() == Some(expected_origin)
            && s.node_id.as_deref() == Some(expected_node_id)
        {
            return Ok(StartedLocal {
                profile: s,
                action: "attached",
            });
        }
        Err(HostError::LocalStateChanged)
    }
    pub async fn start(
        &self,
        p: &LocalProfile,
        config: &LocalHostEnvConfig,
        initial_cwd: Option<&str>,
    ) -> Result<StartedLocal> {
        let mut s = self.probe(p).await?;
        if s.state == "stopping" {
            s = tokio::time::timeout(Duration::from_secs(15), async {
                loop {
                    let next = self.probe(p).await?;
                    if next.state != "stopping" {
                        return Ok(next);
                    }
                    tokio::time::sleep(Duration::from_millis(150)).await;
                }
            })
            .await
            .map_err(|_| HostError::Transport)??;
        }
        if s.state == "running" {
            return Ok(StartedLocal {
                profile: s,
                action: "attached",
            });
        }
        if s.state == "opening" {
            let wait_opening = async {
                loop {
                    match self.probe(p).await {
                        Ok(snapshot) if snapshot.state == "running" => {
                            if let Some(origin) = snapshot.origin.as_deref() {
                                if self.control(p, origin).await.is_ok() {
                                    return Ok(StartedLocal {
                                        profile: snapshot,
                                        action: "attached",
                                    });
                                }
                            }
                        }
                        Ok(snapshot) if snapshot.state == "opening" => {}
                        Ok(snapshot) if snapshot.state.starts_with("blocked_") => {
                            return Err(HostError::MaintenanceBlocked);
                        }
                        Ok(_) => return Err(HostError::LocalSpawnFailed),
                        Err(e @ HostError::FingerprintMismatch) => return Err(e),
                        Err(_) => {}
                    }
                    tokio::time::sleep(Duration::from_millis(150)).await;
                }
            };
            return tokio::time::timeout(Duration::from_secs(25), wait_opening)
                .await
                .map_err(|_| HostError::Transport)?;
        }
        if s.state.starts_with("blocked_") {
            return Err(HostError::MaintenanceBlocked);
        }
        if s.state == "invalid_home" {
            return Err(HostError::InvalidInput);
        }
        let home = Path::new(&p.pakka_home);
        let cwd = if s.state == "needs_init" {
            let dir = PathBuf::from(
                initial_cwd
                    .filter(|s| !s.is_empty())
                    .ok_or(HostError::NeedsInitialCwd)?,
            );
            validate_path(&dir)?;
            if !dir.is_dir() {
                return Err(HostError::InvalidInput);
            }
            Some(dir)
        } else {
            None
        };
        if s.release_valid == Some(false) {
            return Err(HostError::ReleaseInvalid);
        }
        let (node, _) = resolve_node(config).await?;
        let entry = resolve_entry(home, config, Some(&node))?;
        private_dir(&home.join("logs"))?;
        let log_path = home.join("logs/gui-host.log");
        validate_path(&log_path)?;
        let log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|_| HostError::LocalSpawnFailed)?;
        let mut cmd = tokio::process::Command::new(node);
        cmd.arg(entry.path)
            .arg("--no-open")
            .env("PAKKA_HOME", home)
            .env_remove("PAKKA_CONFIG")
            .env_remove("PAKKA_RELEASE_ID")
            .stdin(Stdio::null())
            .stdout(log.try_clone().map_err(|_| HostError::LocalSpawnFailed)?)
            .stderr(log)
            .current_dir(cwd.as_deref().unwrap_or(home));
        if let Some(id) = entry.release_id {
            cmd.env("PAKKA_RELEASE_ID", id);
        }
        #[cfg(windows)]
        cmd.creation_flags(0x08000000 | 0x00000200);
        #[cfg(unix)]
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let mut child = cmd.spawn().map_err(|_| HostError::LocalSpawnFailed)?;
        let wait = async {
            loop {
                if child
                    .try_wait()
                    .map_err(|_| HostError::LocalSpawnFailed)?
                    .is_some()
                {
                    return Err(HostError::LocalSpawnFailed);
                }
                // During child bootstrap on Windows, writeExclusive creates 0-byte files before
                // applying private ACLs and flushing JSON; keep polling while child is alive,
                // but fail closed immediately on any cryptographic identity mismatch.
                match self.probe(p).await {
                    Ok(snapshot) if snapshot.state == "running" => {
                        if let Some(origin) = snapshot.origin.as_deref() {
                            if self.control(p, origin).await.is_ok() {
                                return Ok(StartedLocal {
                                    profile: snapshot,
                                    action: "spawned",
                                });
                            }
                        }
                    }
                    Err(e @ HostError::FingerprintMismatch) => return Err(e),
                    Ok(_) | Err(_) => {}
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
        };
        // Dropping Child never kills the daemon. An expired deadline means unknown outcome.
        tokio::time::timeout(Duration::from_secs(25), wait)
            .await
            .map_err(|_| HostError::Transport)?
    }
    async fn control(
        &self,
        p: &LocalProfile,
        expected_origin: &str,
    ) -> Result<(LocalControl, PathBuf)> {
        for root in data_roots(Path::new(&p.pakka_home))? {
            let path = root.join("pair-control/active.json");
            if exists(&path) {
                if let Some(LiveProbe::Running(_, _, origin, _)) = self.live(&root).await? {
                    if origin == expected_origin {
                        return Ok((read_control(&path)?, path));
                    }
                }
            }
        }
        Err(HostError::InvalidInput)
    }
    pub async fn pairing(&self, p: &LocalProfile, expected_origin: &str) -> Result<Pairing> {
        let (c, _) = self.control(p, expected_origin).await?;
        for retry in 0..10 {
            let (status, body) = self.control_request(&c, "pair-codes", Method::POST).await?;
            if status == 200 {
                #[derive(Deserialize)]
                struct Issued {
                    uri: String,
                }
                let issued: Issued =
                    serde_json::from_slice(&body).map_err(|_| HostError::InvalidInput)?;
                let uri = Zeroizing::new(issued.uri);
                return Pairing::parse(&uri);
            }
            if !matches!(status, 403 | 503) || retry == 9 {
                return Err(HostError::Http(status));
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        Err(HostError::Transport)
    }
    pub async fn stop(&self, p: &LocalProfile) -> Result<LocalProfileSnapshot> {
        let s = self.probe(p).await?;
        let roots = data_roots(Path::new(&p.pakka_home))?;
        if s.state == "stopping" {
            return tokio::time::timeout(Duration::from_secs(15), async {
                loop {
                    let any_active = roots
                        .iter()
                        .any(|r| exists(&r.join("pair-control/active.json")));
                    let ping_gone = match s.origin.as_deref() {
                        Some(ep) => matches!(self.ping(ep).await, Err(HostError::Transport)),
                        None => true,
                    };
                    if !any_active && ping_gone {
                        return self.probe(p).await;
                    }
                    tokio::time::sleep(Duration::from_millis(150)).await;
                }
            })
            .await
            .map_err(|_| HostError::Transport)?;
        }
        if s.state == "opening" {
            for root in &roots {
                if let Some(LiveProbe::Opening(active)) = self.live(root).await? {
                    let c = read_control(&active)?;
                    let (status, _) = self.control_request(&c, "local-stop", Method::POST).await?;
                    if matches!(status, 403 | 404) {
                        return Err(HostError::LocalStopUnsupported);
                    }
                    if !(200..300).contains(&status) {
                        return Err(HostError::Http(status));
                    }
                    return tokio::time::timeout(Duration::from_secs(15), async {
                        loop {
                            if !exists(&active) {
                                let next = self.probe(p).await?;
                                if !matches!(
                                    next.state.as_str(),
                                    "opening" | "running" | "stopping"
                                ) {
                                    return Ok(next);
                                }
                            }
                            tokio::time::sleep(Duration::from_millis(150)).await;
                        }
                    })
                    .await
                    .map_err(|_| HostError::Transport)?;
                }
            }
            return self.probe(p).await;
        }
        if s.state != "running" {
            return Ok(s);
        }
        let (c, active) = match self
            .control(p, s.origin.as_deref().ok_or(HostError::InvalidInput)?)
            .await
        {
            Ok(c) => c,
            Err(_) if !s.can_graceful_stop => return Err(HostError::LocalStopUnsupported),
            Err(e) => return Err(e),
        };
        let (status, _) = self.control_request(&c, "local-stop", Method::POST).await?;
        if matches!(status, 403 | 404) {
            return Err(HostError::LocalStopUnsupported);
        }
        if !(200..300).contains(&status) {
            return Err(HostError::Http(status));
        }
        let ep = s.origin.ok_or(HostError::InvalidInput)?;
        tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                if !exists(&active) && matches!(self.ping(&ep).await, Err(HostError::Transport)) {
                    let next = self.probe(p).await?;
                    if !matches!(next.state.as_str(), "running" | "stopping") {
                        return Ok(next);
                    }
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
        })
        .await
        .map_err(|_| HostError::Transport)?
    }
}
enum LiveProbe {
    Running(Value, GuiNodePingResponse, String, bool),
    Opening(PathBuf),
    Stopping(Value, Option<String>),
}
fn loopback_origin(raw: &str) -> Result<String> {
    let ep = crate::pairing::origin(raw)?;
    let u = url::Url::parse(&ep).map_err(|_| HostError::InvalidInput)?;
    if u.scheme() != "http" || !matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")) {
        return Err(HostError::InvalidInput);
    }
    Ok(ep)
}
pub fn data_roots(home: &Path) -> Result<Vec<PathBuf>> {
    validate_path(home)?;
    let mut roots = vec![home.join("data")];
    let target = home.join("maintenance-target.json");
    if exists(&target) {
        let v = json(&target)?;
        if v["version"] != 1 {
            return Err(HostError::InvalidInput);
        }
        roots.push(PathBuf::from(
            v["dataDir"].as_str().ok_or(HostError::InvalidInput)?,
        ));
    }
    let launch = home.join("launch.json");
    let config = if exists(&launch) {
        let v = json(&launch)?;
        if v["config"]["kind"] == "json" {
            Some(PathBuf::from(
                v["config"]["path"]
                    .as_str()
                    .ok_or(HostError::InvalidInput)?,
            ))
        } else {
            None
        }
    } else if exists(&home.join("config.json")) {
        Some(home.join("config.json"))
    } else {
        None
    };
    if let Some(path) = config {
        let v = json(&path)?;
        let raw = v["runtime"]["dataDir"]
            .as_str()
            .or_else(|| v["host"]["runtime"]["dataDir"].as_str())
            .ok_or(HostError::InvalidInput)?;
        roots.push(path.parent().ok_or(HostError::InvalidInput)?.join(raw));
    }
    for root in &roots {
        validate_path(root)?;
    }
    roots.dedup();
    Ok(roots)
}
pub fn read_logs(p: &LocalProfile, max_bytes: usize) -> Result<String> {
    let path = Path::new(&p.pakka_home).join("logs/gui-host.log");
    validate_path(&path)?;
    if !exists(&path) {
        return Ok(String::new());
    }
    let mut file = File::open(path).map_err(|_| HostError::InvalidInput)?;
    let meta = file.metadata().map_err(|_| HostError::InvalidInput)?;
    if !meta.is_file() {
        return Err(HostError::InvalidInput);
    }
    let cap = max_bytes.min(256 * 1024) as u64;
    file.seek(SeekFrom::Start(meta.len().saturating_sub(cap)))
        .map_err(|_| HostError::InvalidInput)?;
    let mut out = vec![];
    file.take(cap)
        .read_to_end(&mut out)
        .map_err(|_| HostError::InvalidInput)?;
    Ok(redact_log_secrets(&String::from_utf8_lossy(&out)))
}
fn redact_log_secrets(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    let markers = ["#session=", "?token=", "&token=", "X-Pakka-Pair-Control:"];
    while !rest.is_empty() {
        let next = markers
            .iter()
            .filter_map(|m| rest.find(m).map(|idx| (idx, *m)))
            .min_by_key(|(idx, _)| *idx);
        let Some((idx, marker)) = next else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..idx + marker.len()]);
        rest = &rest[idx + marker.len()..];
        let ws = rest.len() - rest.trim_start_matches(' ').len();
        if ws > 0 {
            out.push_str(&rest[..ws]);
            rest = &rest[ws..];
        }
        let token_len = rest
            .bytes()
            .take_while(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
            .count();
        if token_len >= 12 {
            out.push_str("[REDACTED]");
            rest = &rest[token_len..];
        }
    }
    out
}
fn private_dir(path: &Path) -> Result<()> {
    validate_path(path)?;
    fs::create_dir_all(path).map_err(|_| HostError::InvalidInput)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .map_err(|_| HostError::InvalidInput)?;
    }
    Ok(())
}
