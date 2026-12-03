use crate::{state::Sessions, AsyncMutex, HostError};
use pakka_gui_host_core::{error::Result, local_host::*};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::Arc,
};
#[cfg(test)]
mod tests;

pub struct LocalState {
    pub registry: Mutex<LocalRegistry>,
    pub supervisor: LocalSupervisor,
    locks: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
    picked_dirs: Mutex<HashSet<String>>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileInput {
    pub id: Option<String>,
    pub name: String,
    pub pakka_home: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalStartResult {
    pub profile: LocalProfileSnapshot,
    pub action: &'static str,
    pub paired: bool,
    pub node_id: String,
    pub display_name: String,
    pub fingerprint: String,
    pub active_endpoint: String,
    pub endpoints: Vec<String>,
}
impl LocalState {
    pub fn open(dir: PathBuf, seeds: Vec<LocalProfile>) -> Result<Self> {
        Ok(Self {
            registry: Mutex::new(LocalRegistry::open(dir, seeds)?),
            supervisor: LocalSupervisor::new()?,
            locks: Mutex::default(),
            picked_dirs: Mutex::default(),
        })
    }
    pub fn record_picked_dir(&self, path: &str) {
        let key = if cfg!(windows) {
            path.to_lowercase()
        } else {
            path.to_owned()
        };
        let mut set = self.picked_dirs.lock();
        if set.len() >= 64 {
            set.clear();
        }
        set.insert(key);
    }
    pub fn is_picked_dir(&self, path: &str) -> bool {
        let key = if cfg!(windows) {
            path.to_lowercase()
        } else {
            path.to_owned()
        };
        self.picked_dirs.lock().contains(&key)
    }
    pub async fn preview_start_prompt(
        &self,
        sessions: &AsyncMutex<Sessions>,
        id: &str,
        initial_cwd: Option<&str>,
    ) -> Result<Option<(String, String)>> {
        let p = self.registry.lock().profile(id)?;
        let snap = self.supervisor.probe(&p).await?;
        if snap.state == "running" {
            if let (Some(origin), Some(node_id)) = (snap.origin.as_deref(), snap.node_id.as_deref())
            {
                let already_authorized = sessions
                    .lock()
                    .await
                    .ping(origin, Some(node_id))
                    .await
                    .is_ok();
                if already_authorized {
                    return Ok(None);
                }
                return Ok(Some((
                    "连接本机 Pakka 实例".into(),
                    format!(
                        "允许连接本机正在运行的实例「{}」并授予当前客户端访问权限？\n\n监听地址：{origin}\n数据目录：{}",
                        p.name, p.pakka_home
                    ),
                )));
            }
        }
        if snap.state.starts_with("blocked_") || snap.state == "invalid_home" {
            return Ok(None);
        }
        if snap.state == "needs_init" && initial_cwd.map(str::trim).unwrap_or("").is_empty() {
            return Ok(None);
        }
        let cwd_note = match initial_cwd.map(str::trim).filter(|s| !s.is_empty()) {
            Some(cwd) => format!("\n工作目录：{cwd}"),
            None => String::new(),
        };
        Ok(Some((
            "启动本机 Pakka 实例".into(),
            format!(
                "允许在本机后台启动并连接 Pakka 实例「{}」？\n\n数据目录：{}{cwd_note}",
                p.name, p.pakka_home
            ),
        )))
    }
    fn lock(&self, id: &str) -> Arc<AsyncMutex<()>> {
        self.locks.lock().entry(id.into()).or_default().clone()
    }
    pub async fn start_and_pair(
        &self,
        sessions: &AsyncMutex<Sessions>,
        id: &str,
        initial_cwd: Option<&str>,
    ) -> Result<LocalStartResult> {
        let lock = self.lock(id);
        let _guard = lock.lock().await;
        let (p, config) = {
            let r = self.registry.lock();
            (r.profile(id)?, r.config())
        };
        // Process readiness has its own profile lock; remote sessions stay usable during the wait.
        let started = self.supervisor.start(&p, &config, initial_cwd).await?;
        let origin = started
            .profile
            .origin
            .clone()
            .ok_or(HostError::InvalidInput)?;
        let mut sessions = sessions.lock().await;
        let (ping, _) = sessions.ping(&origin, None).await?;
        if started.profile.node_id.as_deref() != Some(&ping.node_id)
            || started.profile.fingerprint.as_deref() != Some(&ping.fingerprint)
        {
            return Err(HostError::FingerprintMismatch);
        }
        let paired = match sessions.ping(&origin, Some(&ping.node_id)).await {
            Ok(_) => false,
            Err(HostError::Unauthenticated | HostError::EndpointNotApproved) => {
                let pairing = self.supervisor.pairing(&p, &origin).await?;
                if pairing.node_id != ping.node_id || pairing.fingerprint != ping.fingerprint {
                    return Err(HostError::FingerprintMismatch);
                }
                sessions.exchange(pairing, &origin).await?;
                true
            }
            Err(e) => return Err(e),
        };
        Ok(LocalStartResult {
            profile: started.profile,
            action: started.action,
            paired,
            node_id: ping.node_id,
            display_name: ping.display_name,
            fingerprint: ping.fingerprint,
            active_endpoint: origin.clone(),
            endpoints: vec![origin],
        })
    }
    pub async fn stop(&self, id: &str) -> Result<LocalProfileSnapshot> {
        let lock = self.lock(id);
        let _guard = lock.lock().await;
        let p = self.registry.lock().profile(id)?;
        self.supervisor.stop(&p).await
    }
    pub async fn save(&self, input: ProfileInput) -> Result<LocalProfileSnapshot> {
        let lock = self.lock(input.id.as_deref().unwrap_or("new-profile"));
        let _guard = lock.lock().await;
        let p = self
            .registry
            .lock()
            .save_profile(input.id, input.name, input.pakka_home)?;
        self.supervisor.probe(&p).await
    }
    pub async fn remove(&self, id: &str) -> Result<()> {
        let lock = self.lock(id);
        let _guard = lock.lock().await;
        self.registry.lock().remove(id)
    }
}
