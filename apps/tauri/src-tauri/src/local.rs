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
    pub async fn plan_start(
        &self,
        sessions: &AsyncMutex<Sessions>,
        id: &str,
        initial_cwd: Option<&str>,
    ) -> Result<StartPlan> {
        let p = self.registry.lock().profile(id)?;
        let snap = self.supervisor.probe(&p).await?;
        let norm_cwd = initial_cwd
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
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
                    return Ok(StartPlan::AuthorizedAttach {
                        pakka_home: p.pakka_home,
                        origin: origin.into(),
                        node_id: node_id.into(),
                    });
                }
                return Ok(StartPlan::ConfirmAttach {
                    title: "连接本机 Pakka 实例".into(),
                    message: format!(
                        "允许连接本机正在运行的实例「{}」并授予当前客户端访问权限？\n\n监听地址：{origin}\n数据目录：{}",
                        p.name, p.pakka_home
                    ),
                    pakka_home: p.pakka_home,
                    origin: origin.into(),
                    node_id: node_id.into(),
                });
            }
        }
        if snap.state.starts_with("blocked_")
            || snap.state == "invalid_home"
            || (snap.state == "needs_init" && norm_cwd.is_none())
        {
            return Ok(StartPlan::ImmediateReject {
                pakka_home: p.pakka_home,
                initial_cwd: norm_cwd,
            });
        }
        let cwd_note = match norm_cwd.as_deref() {
            Some(cwd) => format!("\n工作目录：{cwd}"),
            None => String::new(),
        };
        Ok(StartPlan::ConfirmSpawn {
            title: "启动本机 Pakka 实例".into(),
            message: format!(
                "允许在本机后台启动并连接 Pakka 实例「{}」？\n\n数据目录：{}{cwd_note}",
                p.name, p.pakka_home
            ),
            pakka_home: p.pakka_home,
            initial_cwd: norm_cwd,
        })
    }
    #[cfg(test)]
    pub async fn preview_start_prompt(
        &self,
        sessions: &AsyncMutex<Sessions>,
        id: &str,
        initial_cwd: Option<&str>,
    ) -> Result<Option<(String, String)>> {
        Ok(self
            .plan_start(sessions, id, initial_cwd)
            .await?
            .prompt()
            .map(|(t, m)| (t.to_owned(), m.to_owned())))
    }
    fn lock(&self, id: &str) -> Arc<AsyncMutex<()>> {
        self.locks.lock().entry(id.into()).or_default().clone()
    }
    pub async fn execute_start(
        &self,
        sessions: &AsyncMutex<Sessions>,
        id: &str,
        plan: &StartPlan,
    ) -> Result<LocalStartResult> {
        let lock = self.lock(id);
        let _guard = lock.lock().await;
        let (p, config) = {
            let r = self.registry.lock();
            (r.profile(id)?, r.config())
        };
        if !same_home(&p.pakka_home, plan.pakka_home()) {
            return Err(HostError::LocalStateChanged);
        }
        // Process readiness has its own profile lock; remote sessions stay usable during the wait.
        let started = match plan {
            StartPlan::AuthorizedAttach {
                origin, node_id, ..
            }
            | StartPlan::ConfirmAttach {
                origin, node_id, ..
            } => self.supervisor.attach_running(&p, origin, node_id).await?,
            StartPlan::ConfirmSpawn { initial_cwd, .. }
            | StartPlan::ImmediateReject { initial_cwd, .. } => {
                self.supervisor
                    .start(&p, &config, initial_cwd.as_deref())
                    .await?
            }
        };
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
                if matches!(plan, StartPlan::AuthorizedAttach { .. }) {
                    return Err(HostError::LocalStateChanged);
                }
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
    #[cfg(test)]
    pub async fn start_and_pair(
        &self,
        sessions: &AsyncMutex<Sessions>,
        id: &str,
        initial_cwd: Option<&str>,
    ) -> Result<LocalStartResult> {
        let plan = self.plan_start(sessions, id, initial_cwd).await?;
        self.execute_start(sessions, id, &plan).await
    }
    pub async fn stop_verified(
        &self,
        id: &str,
        expected_home: &str,
    ) -> Result<LocalProfileSnapshot> {
        let lock = self.lock(id);
        let _guard = lock.lock().await;
        let p = self.registry.lock().profile(id)?;
        if !same_home(&p.pakka_home, expected_home) {
            return Err(HostError::LocalStateChanged);
        }
        self.supervisor.stop(&p).await
    }
    #[cfg(test)]
    pub async fn stop(&self, id: &str) -> Result<LocalProfileSnapshot> {
        let expected_home = self.registry.lock().profile(id)?.pakka_home;
        self.stop_verified(id, &expected_home).await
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
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StartPlan {
    AuthorizedAttach {
        pakka_home: String,
        origin: String,
        node_id: String,
    },
    ConfirmAttach {
        title: String,
        message: String,
        pakka_home: String,
        origin: String,
        node_id: String,
    },
    ConfirmSpawn {
        title: String,
        message: String,
        pakka_home: String,
        initial_cwd: Option<String>,
    },
    ImmediateReject {
        pakka_home: String,
        initial_cwd: Option<String>,
    },
}
impl StartPlan {
    pub fn pakka_home(&self) -> &str {
        match self {
            Self::AuthorizedAttach { pakka_home, .. }
            | Self::ConfirmAttach { pakka_home, .. }
            | Self::ConfirmSpawn { pakka_home, .. }
            | Self::ImmediateReject { pakka_home, .. } => pakka_home,
        }
    }
    pub fn prompt(&self) -> Option<(&str, &str)> {
        match self {
            Self::ConfirmAttach { title, message, .. }
            | Self::ConfirmSpawn { title, message, .. } => Some((title, message)),
            Self::AuthorizedAttach { .. } | Self::ImmediateReject { .. } => None,
        }
    }
}
pub(crate) fn same_home(a: &str, b: &str) -> bool {
    let a = a.trim();
    let b = b.trim();
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}
