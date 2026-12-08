//! Desktop supervisor. No SQLite access, recovery, credential IPC or process termination.
mod maintenance;
pub use maintenance::*;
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

#[cfg(test)]
mod running_release_tests {
    use super::*;
    #[test]
    fn running_release_is_optional_and_strictly_decoded_without_selection_fallback() {
        let value = serde_json::json!({"runningRelease": {
            "id": "a".repeat(64), "version": "0.1.0-alpha.8", "entrySha256": "b".repeat(64)
        }});
        assert_eq!(running_release(&value).unwrap().id, "a".repeat(64));
        for value in [
            serde_json::json!({}),
            serde_json::json!({"runningRelease": null}),
            serde_json::json!({"runningRelease": {"id":"bad", "version":"0.1.0", "entrySha256":"b".repeat(64)}}),
            serde_json::json!({"runningRelease": {"id":"a".repeat(64), "version":"secret\nvalue", "entrySha256":"b".repeat(64)}}),
        ] {
            assert!(running_release(&value).is_none());
        }
    }
}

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
    shutdown_unconfirmed: bool,
}
impl LocalControl {
    pub fn digest(&self) -> [u8; 32] {
        use sha2::{Digest, Sha256};
        let mut h = Sha256::new();
        h.update(self.port.to_le_bytes());
        h.update(b":");
        h.update(self.secret.as_bytes());
        h.finalize().into()
    }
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
        #[serde(default)]
        phase: Option<String>,
    }
    let record: Record = serde_json::from_slice(&raw).map_err(|_| HostError::InvalidInput)?;
    let secret = Zeroizing::new(record.secret);
    if record.port == 0 || secret.len() != 43 || !crate::pairing::token_chars(&secret) {
        return Err(HostError::InvalidInput);
    }
    Ok(LocalControl {
        port: record.port,
        secret,
        shutdown_unconfirmed: record.phase.as_deref() == Some("shutdown_unconfirmed"),
    })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningRelease {
    pub id: String,
    pub version: String,
    pub entry_sha256: String,
}
fn running_release(status: &Value) -> Option<RunningRelease> {
    let release: RunningRelease =
        serde_json::from_value(status.get("runningRelease")?.clone()).ok()?;
    let hash = |s: &str| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    };
    if !hash(&release.id)
        || !hash(&release.entry_sha256)
        || release.version.is_empty()
        || release.version.len() > 96
        || !release
            .version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    {
        return None;
    }
    Some(release)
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_verification: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_observed_at_ms: Option<u64>,
    pub pid: Option<u32>,
    pub origin: Option<String>,
    pub node_id: Option<String>,
    pub fingerprint: Option<String>,
    pub session_id: Option<String>,
    pub running_release: Option<RunningRelease>,
    pub can_graceful_stop: bool,
    pub blocker_detail: Option<String>,
    pub log_path: String,
}
#[derive(Clone, Debug)]
pub struct ProbeDetail {
    pub snapshot: LocalProfileSnapshot,
    pub boot_id: Option<String>,
    pub control_digest: Option<[u8; 32]>,
    pub has_init_files: bool,
}
pub struct StartedLocal {
    pub profile: LocalProfileSnapshot,
    pub boot_id: String,
    pub action: &'static str,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StopTarget {
    Running {
        origin: String,
        node_id: String,
        boot_id: String,
        control_digest: [u8; 32],
    },
    Opening {
        control_digest: [u8; 32],
    },
    Stopping {
        origin: Option<String>,
        control_digest: Option<[u8; 32]>,
    },
}
#[derive(Clone)]
pub struct LocalSupervisor {
    client: Client,
    probe_client: Client,
    #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
    dev_driver_breakaway: bool,
}
impl LocalSupervisor {
    pub fn new() -> Result<Self> {
        Ok(Self {
            client: Client::builder()
                .no_proxy()
                .redirect(Policy::none())
                .retry(reqwest::retry::never())
                // Leave headroom above hyper's 300ms Happy Eyeballs timer for http://localhost
                // when only IPv4 127.0.0.1 is bound on Windows.
                .connect_timeout(Duration::from_millis(650))
                .timeout(Duration::from_secs(2))
                .build()
                .map_err(|_| HostError::Transport)?,
            probe_client: Client::builder()
                .no_proxy()
                .redirect(Policy::none())
                .retry(reqwest::retry::never())
                // Direct IP-literal loopback probes (127.0.0.1 / [::1]) need no DNS or Happy Eyeballs;
                // a tight connect_timeout avoids Windows' ~2s SYN-retry stall on closed ports.
                .connect_timeout(Duration::from_millis(120))
                .timeout(Duration::from_secs(2))
                .build()
                .map_err(|_| HostError::Transport)?,
            #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
            dev_driver_breakaway: false,
        })
    }
    #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
    pub fn allow_dev_driver_breakaway(&mut self) {
        self.dev_driver_breakaway = true;
    }
    async fn request_with(
        client: &Client,
        endpoint: &str,
        route: &str,
        method: Method,
        control: Option<&LocalControl>,
    ) -> Result<(u16, Zeroizing<Vec<u8>>)> {
        let mut req = client.request(method.clone(), format!("{endpoint}/pakka-webui/{route}"));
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
    async fn request(
        &self,
        endpoint: &str,
        route: &str,
        method: Method,
        control: Option<&LocalControl>,
    ) -> Result<(u16, Zeroizing<Vec<u8>>)> {
        Self::request_with(&self.client, endpoint, route, method, control).await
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
    async fn ping_with(&self, client: &Client, endpoint: &str) -> Result<GuiNodePingResponse> {
        let (status, body) =
            Self::request_with(client, endpoint, "ping", Method::GET, None).await?;
        if status != 200 {
            return Err(HostError::Http(status));
        }
        let p = serde_json::from_slice(&body).map_err(|_| HostError::InvalidPing)?;
        verify_ping_signature(&p, None, now_ms())?;
        Ok(p)
    }
    pub async fn ping(&self, endpoint: &str) -> Result<GuiNodePingResponse> {
        self.ping_with(&self.client, endpoint).await
    }
    async fn live_control(&self, root: &Path) -> Result<Option<LiveProbe>> {
        let active = root.join("pair-control/active.json");
        if exists(&active) {
            let c = read_control(&active)?;
            if !c.shutdown_unconfirmed {
                let digest = c.digest();
                match self.control_request(&c, "local-status", Method::GET).await {
                    Ok((200, body)) => {
                        let v: Value =
                            serde_json::from_slice(&body).map_err(|_| HostError::InvalidInput)?;
                        if v["phase"] == "stopping" {
                            let ep = v["origin"]
                                .as_str()
                                .and_then(|raw| loopback_origin(raw).ok());
                            return Ok(Some(LiveProbe::Stopping(v, ep, Some(digest))));
                        }
                        let ep =
                            loopback_origin(v["origin"].as_str().ok_or(HostError::InvalidInput)?)?;
                        let p = self.ping(&ep).await?;
                        if v["nodeId"] != p.node_id
                            || v["fingerprint"] != p.fingerprint
                            || v["bootId"] != p.boot_id
                        {
                            return Err(HostError::FingerprintMismatch);
                        }
                        return Ok(Some(LiveProbe::Running(
                            v,
                            Box::new(p),
                            ep,
                            true,
                            Some(digest),
                        )));
                    }
                    Ok((403 | 404, _)) | Err(HostError::Transport) => {}
                    Ok((503, _)) => return Ok(Some(LiveProbe::Opening(digest))),
                    Ok((status, _)) => return Err(HostError::Http(status)),
                    Err(e) => return Err(e),
                }
            }
        }
        Ok(None)
    }
    async fn live(&self, root: &Path) -> Result<Option<LiveProbe>> {
        if let Some(found) = self.live_control(root).await? {
            return Ok(Some(found));
        }
        let state = root.join("launcher-state.json");
        if exists(&state) {
            let v = json(&state)?;
            if let Ok(port_num) = port(&v) {
                let ep1 = format!("http://127.0.0.1:{port_num}");
                let ep2 = format!("http://[::1]:{port_num}");
                let (r1, r2) = tokio::join!(
                    self.ping_with(&self.probe_client, &ep1),
                    self.ping_with(&self.probe_client, &ep2),
                );
                for (ep, res) in [(ep1, r1), (ep2, r2)] {
                    match res {
                        Ok(p) => {
                            return Ok(Some(LiveProbe::Running(v, Box::new(p), ep, false, None)))
                        }
                        Err(HostError::Transport | HostError::Http(_)) => {}
                        Err(e) => return Err(e),
                    }
                }
            }
        }
        Ok(None)
    }
    pub async fn probe(&self, p: &LocalProfile) -> Result<LocalProfileSnapshot> {
        Ok(self.probe_detail(p).await?.snapshot)
    }
    pub async fn probe_detail(&self, p: &LocalProfile) -> Result<ProbeDetail> {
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
            release_verification: None,
            release_observed_at_ms: None,
            pid: None,
            origin: None,
            node_id: None,
            fingerprint: None,
            session_id: None,
            running_release: None,
            can_graceful_stop: false,
            blocker_detail: None,
            log_path: home.join("logs/gui-host.log").to_string_lossy().into(),
        };
        if validate_path(home).is_err() || (exists(home) && !home.is_dir()) {
            s.state = "invalid_home".into();
            return Ok(ProbeDetail {
                snapshot: s,
                boot_id: None,
                control_digest: None,
                has_init_files: false,
            });
        }
        if exists(&home.join("active-release.json")) {
            match observe_active_release_display(home) {
                Ok(obs) => {
                    s.release_id = Some(obs.release_id);
                    s.release_valid = Some(true);
                    s.release_verification = Some(obs.verification.into());
                    s.release_observed_at_ms = Some(obs.observed_at_ms);
                }
                Err(_) => {
                    s.release_valid = Some(false);
                    s.release_verification = Some("verified".into());
                    s.release_observed_at_ms = Some(now_ms());
                }
            }
        }
        let roots = match data_roots(home) {
            Ok(r) => r,
            Err(_) => {
                s.state = "invalid_home".into();
                return Ok(ProbeDetail {
                    snapshot: s,
                    boot_id: None,
                    control_digest: None,
                    has_init_files: false,
                });
            }
        };
        let has_init_files = exists(&home.join("launch.json"))
            || roots.iter().any(|r| exists(&r.join("launcher-state.json")));
        if exists(&home.join("launch.json")) {
            let v = json(&home.join("launch.json"))?;
            s.configured_target =
                string(&v["config"], "cwd").or_else(|| string(&v["config"], "path"));
        }
        for root in &roots {
            match self.live(root).await? {
                Some(LiveProbe::Running(v, ping, ep, stop, digest)) => {
                    s.state = "running".into();
                    s.origin = Some(ep);
                    s.node_id = Some(ping.node_id);
                    s.fingerprint = Some(ping.fingerprint);
                    s.pid = v["pid"].as_u64().and_then(|p| u32::try_from(p).ok());
                    s.session_id = string(&v, "sessionId");
                    s.running_release = running_release(&v);
                    s.can_graceful_stop = stop;
                    return Ok(ProbeDetail {
                        snapshot: s,
                        boot_id: Some(ping.boot_id),
                        control_digest: digest,
                        has_init_files,
                    });
                }
                Some(LiveProbe::Opening(digest)) => {
                    s.state = "opening".into();
                    s.can_graceful_stop = true;
                    return Ok(ProbeDetail {
                        snapshot: s,
                        boot_id: None,
                        control_digest: Some(digest),
                        has_init_files,
                    });
                }
                Some(LiveProbe::Stopping(v, ep, digest)) => {
                    s.state = "stopping".into();
                    s.origin = ep;
                    s.pid = v["pid"].as_u64().and_then(|p| u32::try_from(p).ok());
                    s.session_id = string(&v, "sessionId");
                    return Ok(ProbeDetail {
                        snapshot: s,
                        boot_id: string(&v, "bootId"),
                        control_digest: digest,
                        has_init_files,
                    });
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
                    return Ok(ProbeDetail {
                        snapshot: s,
                        boot_id: None,
                        control_digest: None,
                        has_init_files,
                    });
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
                    return Ok(ProbeDetail {
                        snapshot: s,
                        boot_id: None,
                        control_digest: None,
                        has_init_files,
                    });
                }
            }
            let active = root.join("pair-control/active.json");
            if exists(&active) {
                if let Ok(c) = read_control(&active) {
                    if c.shutdown_unconfirmed {
                        s.state = "blocked_unconfirmed_shutdown".into();
                        s.blocker_detail = Some(active.to_string_lossy().into());
                        return Ok(ProbeDetail {
                            snapshot: s,
                            boot_id: None,
                            control_digest: None,
                            has_init_files,
                        });
                    }
                }
            }
        }
        if !has_init_files {
            s.state = "needs_init".into();
        }
        Ok(ProbeDetail {
            snapshot: s,
            boot_id: None,
            control_digest: None,
            has_init_files,
        })
    }
    pub async fn attach_running(
        &self,
        p: &LocalProfile,
        expected_origin: &str,
        expected_node_id: &str,
        expected_boot_id: &str,
    ) -> Result<StartedLocal> {
        let d = self.probe_detail(p).await?;
        if d.snapshot.state == "running"
            && d.snapshot.origin.as_deref() == Some(expected_origin)
            && d.snapshot.node_id.as_deref() == Some(expected_node_id)
            && d.boot_id.as_deref() == Some(expected_boot_id)
        {
            return Ok(StartedLocal {
                profile: d.snapshot,
                boot_id: expected_boot_id.into(),
                action: "attached",
            });
        }
        Err(HostError::LocalStateChanged)
    }
    pub async fn attach_opening(
        &self,
        p: &LocalProfile,
        expected_control_digest: &[u8; 32],
    ) -> Result<StartedLocal> {
        let wait_opening = async {
            let mut poll_ms = 20u64;
            loop {
                match self.probe_detail(p).await {
                    Ok(d) if d.snapshot.state == "running" => {
                        if d.control_digest.as_ref() != Some(expected_control_digest) {
                            return Err(HostError::LocalStateChanged);
                        }
                        if let (Some(origin), Some(boot_id)) =
                            (d.snapshot.origin.as_deref(), d.boot_id.clone())
                        {
                            if d.snapshot.can_graceful_stop
                                || self.control_for(p, origin, &boot_id).await.is_ok()
                            {
                                return Ok(StartedLocal {
                                    profile: d.snapshot,
                                    boot_id,
                                    action: "attached",
                                });
                            }
                        }
                    }
                    Ok(d) if d.snapshot.state == "opening" => {
                        if d.control_digest.as_ref() != Some(expected_control_digest) {
                            return Err(HostError::LocalStateChanged);
                        }
                    }
                    Ok(d) if d.snapshot.state.starts_with("blocked_") => {
                        return Err(HostError::MaintenanceBlocked);
                    }
                    Ok(_) => return Err(HostError::LocalStateChanged),
                    Err(e @ HostError::FingerprintMismatch) => return Err(e),
                    Err(_) => {}
                }
                tokio::time::sleep(Duration::from_millis(poll_ms)).await;
                poll_ms = (poll_ms + 15).min(100);
            }
        };
        tokio::time::timeout(Duration::from_secs(25), wait_opening)
            .await
            .map_err(|_| HostError::Transport)?
    }
    pub async fn spawn_expected(
        &self,
        p: &LocalProfile,
        config: &LocalHostEnvConfig,
        expected_needs_init: bool,
        allow_stopping_drain: bool,
        initial_cwd: Option<&str>,
    ) -> Result<StartedLocal> {
        let mut s = self.probe(p).await?;
        if s.state == "stopping" {
            if !allow_stopping_drain {
                return Err(HostError::LocalStateChanged);
            }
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
        if matches!(s.state.as_str(), "running" | "opening") {
            return Err(HostError::LocalStateChanged);
        }
        if s.state.starts_with("blocked_") {
            return Err(HostError::MaintenanceBlocked);
        }
        if s.state == "invalid_home" {
            return Err(HostError::InvalidInput);
        }
        if expected_needs_init && s.state != "needs_init" {
            return Err(HostError::LocalStateChanged);
        }
        if !expected_needs_init && s.state != "stopped" {
            return Err(HostError::LocalStateChanged);
        }
        self.spawn_checked(p, config, &s, initial_cwd).await
    }
    pub async fn start(
        &self,
        p: &LocalProfile,
        config: &LocalHostEnvConfig,
        initial_cwd: Option<&str>,
    ) -> Result<StartedLocal> {
        let mut d = self.probe_detail(p).await?;
        if d.snapshot.state == "stopping" {
            d = tokio::time::timeout(Duration::from_secs(15), async {
                loop {
                    let next = self.probe_detail(p).await?;
                    if next.snapshot.state != "stopping" {
                        return Ok(next);
                    }
                    tokio::time::sleep(Duration::from_millis(150)).await;
                }
            })
            .await
            .map_err(|_| HostError::Transport)??;
        }
        if d.snapshot.state == "running" {
            let boot_id = d.boot_id.ok_or(HostError::InvalidPing)?;
            return Ok(StartedLocal {
                profile: d.snapshot,
                boot_id,
                action: "attached",
            });
        }
        if d.snapshot.state == "opening" {
            let digest = d.control_digest.ok_or(HostError::InvalidInput)?;
            return self.attach_opening(p, &digest).await;
        }
        if d.snapshot.state.starts_with("blocked_") {
            return Err(HostError::MaintenanceBlocked);
        }
        if d.snapshot.state == "invalid_home" {
            return Err(HostError::InvalidInput);
        }
        self.spawn_checked(p, config, &d.snapshot, initial_cwd)
            .await
    }
    async fn spawn_checked(
        &self,
        p: &LocalProfile,
        config: &LocalHostEnvConfig,
        s: &LocalProfileSnapshot,
        initial_cwd: Option<&str>,
    ) -> Result<StartedLocal> {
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
        {
            use windows_sys::Win32::System::Threading::{
                CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW,
            };
            let flags = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
            #[cfg(all(debug_assertions, feature = "dev-driver"))]
            let flags = if self.dev_driver_breakaway {
                flags | windows_sys::Win32::System::Threading::CREATE_BREAKAWAY_FROM_JOB
            } else {
                flags
            };
            cmd.creation_flags(flags);
        }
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
        let expected_pid = child.id();
        let started_at = tokio::time::Instant::now();
        let wait = async {
            let mut poll_ms = 15u64;
            loop {
                if child
                    .try_wait()
                    .map_err(|_| HostError::LocalSpawnFailed)?
                    .is_some()
                {
                    return Err(HostError::LocalSpawnFailed);
                }
                // During child bootstrap on Windows, writeExclusive creates 0-byte files before
                // applying private ACLs and flushing JSON; poll pair-control/active.json directly
                // first so stale launcher-state.json ports never stall startup with dead TCP probes.
                if started_at.elapsed() < Duration::from_secs(2) {
                    if let Ok(roots) = data_roots(home) {
                        for root in &roots {
                            match self.live_control(root).await {
                                Ok(Some(LiveProbe::Running(v, ping, ep, true, _))) => {
                                    let live_pid =
                                        v["pid"].as_u64().and_then(|p| u32::try_from(p).ok());
                                    if let (Some(exp), Some(live)) = (expected_pid, live_pid) {
                                        if live != exp {
                                            return Err(HostError::LocalStateChanged);
                                        }
                                    }
                                    let mut snap = s.clone();
                                    snap.state = "running".into();
                                    snap.origin = Some(ep);
                                    snap.node_id = Some(ping.node_id);
                                    snap.fingerprint = Some(ping.fingerprint);
                                    snap.pid = live_pid;
                                    snap.session_id = string(&v, "sessionId");
                                    snap.running_release = running_release(&v);
                                    snap.can_graceful_stop = true;
                                    if exists(&home.join("launch.json")) {
                                        if let Ok(lv) = json(&home.join("launch.json")) {
                                            snap.configured_target = string(&lv["config"], "cwd")
                                                .or_else(|| string(&lv["config"], "path"));
                                        }
                                    }
                                    return Ok(StartedLocal {
                                        profile: snap,
                                        boot_id: ping.boot_id,
                                        action: "spawned",
                                    });
                                }
                                Err(e @ HostError::FingerprintMismatch) => return Err(e),
                                Ok(_) | Err(_) => {}
                            }
                        }
                    }
                } else {
                    match self.probe_detail(p).await {
                        Ok(d) if d.snapshot.state == "running" => {
                            if let (Some(exp), Some(live_pid)) = (expected_pid, d.snapshot.pid) {
                                if live_pid != exp {
                                    return Err(HostError::LocalStateChanged);
                                }
                            }
                            if let (Some(origin), Some(boot_id)) =
                                (d.snapshot.origin.as_deref(), d.boot_id.clone())
                            {
                                if d.snapshot.can_graceful_stop
                                    || self.control_for(p, origin, &boot_id).await.is_ok()
                                {
                                    return Ok(StartedLocal {
                                        profile: d.snapshot,
                                        boot_id,
                                        action: "spawned",
                                    });
                                }
                            }
                        }
                        // The owned child may reserve its Session before publishing control.
                        Ok(d) if d.snapshot.state == "blocked_unconfirmed_startup" => {}
                        Ok(d) if d.snapshot.state.starts_with("blocked_") => {
                            return Err(HostError::MaintenanceBlocked);
                        }
                        Err(e @ HostError::FingerprintMismatch) => return Err(e),
                        Ok(_) | Err(_) => {}
                    }
                }
                tokio::time::sleep(Duration::from_millis(poll_ms)).await;
                poll_ms = (poll_ms + 10).min(80);
            }
        };
        // Dropping Child never kills the daemon. An expired deadline means unknown outcome.
        tokio::time::timeout(Duration::from_secs(25), wait)
            .await
            .map_err(|_| HostError::Transport)?
    }
    async fn control_for(
        &self,
        p: &LocalProfile,
        expected_origin: &str,
        expected_boot_id: &str,
    ) -> Result<(LocalControl, PathBuf)> {
        for root in data_roots(Path::new(&p.pakka_home))? {
            let path = root.join("pair-control/active.json");
            if exists(&path) {
                if let Some(LiveProbe::Running(_, ping, origin, _, _)) = self.live(&root).await? {
                    if origin == expected_origin && ping.boot_id == expected_boot_id {
                        return Ok((read_control(&path)?, path));
                    }
                }
            }
        }
        Err(HostError::LocalStateChanged)
    }
    fn find_control_by_digest(
        &self,
        p: &LocalProfile,
        expected_digest: &[u8; 32],
    ) -> Result<Option<(LocalControl, PathBuf)>> {
        for root in data_roots(Path::new(&p.pakka_home))? {
            let path = root.join("pair-control/active.json");
            if exists(&path) {
                if let Ok(c) = read_control(&path) {
                    if &c.digest() == expected_digest {
                        return Ok(Some((c, path)));
                    }
                }
            }
        }
        Ok(None)
    }
    pub async fn pairing(
        &self,
        p: &LocalProfile,
        expected_origin: &str,
        expected_boot_id: &str,
    ) -> Result<Pairing> {
        let (c, _) = self
            .control_for(p, expected_origin, expected_boot_id)
            .await?;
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
    async fn wait_for_stop_completion(
        &self,
        p: &LocalProfile,
        active: &Path,
        control: &LocalControl,
        expected_digest: [u8; 32],
        origin: Option<&str>,
    ) -> Result<LocalProfileSnapshot> {
        let mut dead_control_with_preserved_record: u8 = 0;
        tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                let ping_gone = match origin {
                    Some(ep) => matches!(self.ping(ep).await, Err(HostError::Transport)),
                    None => true,
                };
                if !exists(active) {
                    if ping_gone {
                        let next = self.probe(p).await?;
                        if !matches!(next.state.as_str(), "opening" | "running" | "stopping") {
                            return Ok(next);
                        }
                        return Err(HostError::LocalStateChanged);
                    }
                } else {
                    match read_control(active) {
                        Ok(current) if current.shutdown_unconfirmed => {
                            return Err(HostError::Transport);
                        }
                        Ok(current) if current.digest() != expected_digest => {
                            return Err(HostError::LocalStateChanged);
                        }
                        Ok(_) => {
                            match self
                                .control_request(control, "local-status", Method::GET)
                                .await
                            {
                                Ok((200, _)) | Ok((503, _)) => {
                                    dead_control_with_preserved_record = 0;
                                }
                                Err(HostError::Transport) if ping_gone => {
                                    dead_control_with_preserved_record =
                                        dead_control_with_preserved_record.saturating_add(1);
                                    if dead_control_with_preserved_record >= 4 {
                                        return Err(HostError::Transport);
                                    }
                                }
                                _ => {}
                            }
                        }
                        Err(_) => {}
                    }
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
        })
        .await
        .map_err(|_| HostError::Transport)?
    }
    pub async fn stop_target(
        &self,
        p: &LocalProfile,
        target: &StopTarget,
    ) -> Result<LocalProfileSnapshot> {
        match target {
            StopTarget::Running {
                origin,
                node_id,
                boot_id,
                control_digest,
            } => {
                let (c, active) = self
                    .find_control_by_digest(p, control_digest)?
                    .ok_or(HostError::LocalStateChanged)?;
                match self.control_request(&c, "local-status", Method::GET).await {
                    Ok((200, body)) => {
                        let v: Value =
                            serde_json::from_slice(&body).map_err(|_| HostError::InvalidInput)?;
                        if v["phase"] == "stopping" {
                            return self
                                .wait_for_stop_completion(
                                    p,
                                    &active,
                                    &c,
                                    *control_digest,
                                    Some(origin),
                                )
                                .await;
                        }
                        let live_origin =
                            loopback_origin(v["origin"].as_str().ok_or(HostError::InvalidInput)?)?;
                        if live_origin != *origin
                            || v["nodeId"] != *node_id
                            || v["bootId"] != *boot_id
                        {
                            return Err(HostError::LocalStateChanged);
                        }
                        let ping = self
                            .ping(origin)
                            .await
                            .map_err(|_| HostError::LocalStateChanged)?;
                        if ping.node_id != *node_id || ping.boot_id != *boot_id {
                            return Err(HostError::LocalStateChanged);
                        }
                    }
                    Ok((403 | 404, _)) => return Err(HostError::LocalStopUnsupported),
                    Ok((status, _)) => return Err(HostError::Http(status)),
                    Err(HostError::Transport) => return Err(HostError::LocalStateChanged),
                    Err(e) => return Err(e),
                }
                let (status, _) = self.control_request(&c, "local-stop", Method::POST).await?;
                if matches!(status, 403 | 404) {
                    return Err(HostError::LocalStopUnsupported);
                }
                if !(200..300).contains(&status) {
                    return Err(HostError::Http(status));
                }
                self.wait_for_stop_completion(p, &active, &c, *control_digest, Some(origin))
                    .await
            }
            StopTarget::Opening { control_digest } => {
                let (c, active) = self
                    .find_control_by_digest(p, control_digest)?
                    .ok_or(HostError::LocalStateChanged)?;
                let mut origin: Option<String> = None;
                let mut already_stopping = false;
                match self.control_request(&c, "local-status", Method::GET).await {
                    Ok((503, _)) => {}
                    Ok((200, body)) => {
                        let v: Value =
                            serde_json::from_slice(&body).map_err(|_| HostError::InvalidInput)?;
                        origin = v["origin"]
                            .as_str()
                            .and_then(|raw| loopback_origin(raw).ok());
                        already_stopping = v["phase"] == "stopping";
                    }
                    Ok((403 | 404, _)) => return Err(HostError::LocalStopUnsupported),
                    Ok((status, _)) => return Err(HostError::Http(status)),
                    Err(HostError::Transport) => return Err(HostError::LocalStateChanged),
                    Err(e) => return Err(e),
                }
                if !already_stopping {
                    let (status, _) = self.control_request(&c, "local-stop", Method::POST).await?;
                    if matches!(status, 403 | 404) {
                        return Err(HostError::LocalStopUnsupported);
                    }
                    if !(200..300).contains(&status) {
                        return Err(HostError::Http(status));
                    }
                }
                self.wait_for_stop_completion(p, &active, &c, *control_digest, origin.as_deref())
                    .await
            }
            StopTarget::Stopping {
                origin,
                control_digest,
            } => {
                if let Some(digest) = control_digest {
                    if let Some((c, active)) = self.find_control_by_digest(p, digest)? {
                        return self
                            .wait_for_stop_completion(p, &active, &c, *digest, origin.as_deref())
                            .await;
                    }
                    let ping_gone = match origin.as_deref() {
                        Some(ep) => matches!(self.ping(ep).await, Err(HostError::Transport)),
                        None => true,
                    };
                    if ping_gone {
                        let next = self.probe(p).await?;
                        if !matches!(next.state.as_str(), "opening" | "running" | "stopping") {
                            return Ok(next);
                        }
                    }
                    return Err(HostError::LocalStateChanged);
                }
                let roots = data_roots(Path::new(&p.pakka_home))?;
                tokio::time::timeout(Duration::from_secs(15), async {
                    loop {
                        let any_active = roots
                            .iter()
                            .any(|r| exists(&r.join("pair-control/active.json")));
                        let ping_gone = match origin.as_deref() {
                            Some(ep) => matches!(self.ping(ep).await, Err(HostError::Transport)),
                            None => true,
                        };
                        if !any_active && ping_gone {
                            let next = self.probe(p).await?;
                            if !matches!(next.state.as_str(), "opening" | "running" | "stopping") {
                                return Ok(next);
                            }
                            return Err(HostError::LocalStateChanged);
                        }
                        tokio::time::sleep(Duration::from_millis(150)).await;
                    }
                })
                .await
                .map_err(|_| HostError::Transport)?
            }
        }
    }
    pub async fn stop(&self, p: &LocalProfile) -> Result<LocalProfileSnapshot> {
        let d = self.probe_detail(p).await?;
        match d.snapshot.state.as_str() {
            "running" => {
                if !d.snapshot.can_graceful_stop {
                    return Err(HostError::LocalStopUnsupported);
                }
                let target = StopTarget::Running {
                    origin: d.snapshot.origin.ok_or(HostError::InvalidInput)?,
                    node_id: d.snapshot.node_id.ok_or(HostError::InvalidInput)?,
                    boot_id: d.boot_id.ok_or(HostError::InvalidPing)?,
                    control_digest: d.control_digest.ok_or(HostError::LocalStopUnsupported)?,
                };
                self.stop_target(p, &target).await
            }
            "opening" => {
                let target = StopTarget::Opening {
                    control_digest: d.control_digest.ok_or(HostError::LocalStopUnsupported)?,
                };
                self.stop_target(p, &target).await
            }
            "stopping" => {
                let target = StopTarget::Stopping {
                    origin: d.snapshot.origin,
                    control_digest: d.control_digest,
                };
                self.stop_target(p, &target).await
            }
            _ => Ok(d.snapshot),
        }
    }
}
enum LiveProbe {
    Running(
        Value,
        Box<GuiNodePingResponse>,
        String,
        bool,
        Option<[u8; 32]>,
    ),
    Opening([u8; 32]),
    Stopping(Value, Option<String>, Option<[u8; 32]>),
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
