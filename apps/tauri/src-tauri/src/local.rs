use crate::{state::Sessions, AsyncMutex, HostError};
use pakka_gui_host_core::{error::Result, local_host::*};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::Arc,
};
mod upgrade;
pub use upgrade::UpgradeOffer;
#[cfg(test)]
mod tests;

pub struct LocalState {
    pub registry: Mutex<LocalRegistry>,
    pub supervisor: LocalSupervisor,
    locks: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
    picked_dirs: Mutex<HashSet<String>>,
    upgrade_plans: Mutex<HashMap<String, upgrade::PendingUpgrade>>,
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
            upgrade_plans: Mutex::default(),
        })
    }
    #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
    pub fn with_dev_driver_breakaway(mut self) -> Self {
        self.supervisor.allow_dev_driver_breakaway();
        self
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
        let detail = self.supervisor.probe_detail(&p).await?;
        let snap = detail.snapshot;
        let norm_cwd = initial_cwd
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if snap.state == "running" {
            if let (Some(origin), Some(node_id), Some(boot_id)) = (
                snap.origin.as_deref(),
                snap.node_id.as_deref(),
                detail.boot_id.as_deref(),
            ) {
                let already_authorized = Sessions::ping_shared(sessions, origin, Some(node_id))
                    .await
                    .is_ok();
                if already_authorized {
                    return Ok(StartPlan::AuthorizedAttach {
                        pakka_home: p.pakka_home,
                        origin: origin.into(),
                        node_id: node_id.into(),
                        boot_id: boot_id.into(),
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
                    boot_id: boot_id.into(),
                });
            }
            return Ok(StartPlan::ImmediateReject {
                pakka_home: p.pakka_home,
                reason: HostError::LocalStateChanged,
            });
        }
        if snap.state == "opening" {
            let Some(control_digest) = detail.control_digest else {
                return Ok(StartPlan::ImmediateReject {
                    pakka_home: p.pakka_home,
                    reason: HostError::LocalStateChanged,
                });
            };
            return Ok(StartPlan::ConfirmWaitOpening {
                title: "连接正在启动的本机 Pakka 实例".into(),
                message: format!(
                    "允许等待并连接正在启动的本机实例「{}」，并在就绪后授予当前客户端访问权限？\n\n数据目录：{}",
                    p.name, p.pakka_home
                ),
                pakka_home: p.pakka_home,
                control_digest,
            });
        }
        if snap.state.starts_with("blocked_") {
            return Ok(StartPlan::ImmediateReject {
                pakka_home: p.pakka_home,
                reason: HostError::MaintenanceBlocked,
            });
        }
        if snap.state == "invalid_home" {
            return Ok(StartPlan::ImmediateReject {
                pakka_home: p.pakka_home,
                reason: HostError::InvalidInput,
            });
        }
        if snap.release_valid == Some(false) {
            return Ok(StartPlan::ImmediateReject {
                pakka_home: p.pakka_home,
                reason: HostError::ReleaseInvalid,
            });
        }
        let expected_needs_init =
            snap.state == "needs_init" || (snap.state == "stopping" && !detail.has_init_files);
        let bound_cwd = if expected_needs_init {
            let Some(cwd) = norm_cwd else {
                return Ok(StartPlan::ImmediateReject {
                    pakka_home: p.pakka_home,
                    reason: HostError::NeedsInitialCwd,
                });
            };
            let dir = Path::new(&cwd);
            if validate_path(dir).is_err() || !dir.is_dir() {
                return Ok(StartPlan::ImmediateReject {
                    pakka_home: p.pakka_home,
                    reason: HostError::InvalidInput,
                });
            }
            Some(cwd)
        } else {
            None
        };
        let cwd_note = match bound_cwd.as_deref() {
            Some(cwd) => format!("\n工作目录：{cwd}"),
            None => String::new(),
        };
        let writer_target =
            if let ("stopped", Some(session)) = (snap.state.as_str(), snap.session_id.as_deref()) {
                let config = self.registry.lock().config();
                WriterTarget::capture(&p, &config, session)
                    .await
                    .ok()
                    .map(Box::new)
            } else {
                None
            };
        let check_note = if writer_target.is_some() {
            "\n若启动失败，将用同一 CLI 只读核对原会话的写入占用。释放占用需另行确认。"
        } else {
            ""
        };
        Ok(StartPlan::ConfirmSpawn {
            title: "启动本机 Pakka 实例".into(),
            message: format!(
                "允许在本机后台启动并连接 Pakka 实例「{}」？\n\n数据目录：{}{cwd_note}{check_note}",
                p.name, p.pakka_home
            ),
            pakka_home: p.pakka_home,
            expected_needs_init,
            writer_target,
            allow_stopping_drain: snap.state == "stopping",
            initial_cwd: bound_cwd,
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
    async fn stopped_target(
        &self,
        id: &str,
        target: &WriterTarget,
    ) -> Result<(LocalProfile, LocalHostEnvConfig)> {
        let (p, config) = {
            let r = self.registry.lock();
            (r.profile(id)?, r.config())
        };
        let snap = self.supervisor.probe(&p).await?;
        if snap.state != "stopped" || snap.session_id.as_deref() != Some(target.session()) {
            return Err(HostError::LocalStateChanged);
        }
        target.check(&p, &config).await?;
        Ok((p, config))
    }
    pub async fn preview_writer(&self, id: &str, target: &WriterTarget) -> Result<WriterPlan> {
        let lock = self.lock(id);
        let _guard = lock.lock().await;
        self.stopped_target(id, target).await?;
        target.preview().await
    }
    pub async fn release_writer(&self, id: &str, plan: &WriterPlan) -> Result<()> {
        let lock = self.lock(id);
        let _guard = lock.lock().await;
        let (p, config) = self.stopped_target(id, &plan.target).await?;
        plan.apply(&p, &config).await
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
            StartPlan::ImmediateReject { reason, .. } => return Err(*reason),
            StartPlan::AuthorizedAttach {
                origin,
                node_id,
                boot_id,
                ..
            }
            | StartPlan::ConfirmAttach {
                origin,
                node_id,
                boot_id,
                ..
            } => {
                self.supervisor
                    .attach_running(&p, origin, node_id, boot_id)
                    .await?
            }
            StartPlan::ConfirmWaitOpening { control_digest, .. } => {
                self.supervisor.attach_opening(&p, control_digest).await?
            }
            StartPlan::ConfirmSpawn {
                expected_needs_init,
                allow_stopping_drain,
                initial_cwd,
                writer_target,
                ..
            } => {
                if let Some(target) = writer_target {
                    target.check(&p, &config).await?;
                }
                self.supervisor
                    .spawn_expected(
                        &p,
                        &config,
                        *expected_needs_init,
                        *allow_stopping_drain,
                        initial_cwd.as_deref(),
                    )
                    .await?
            }
        };
        let origin = started
            .profile
            .origin
            .clone()
            .ok_or(HostError::InvalidInput)?;
        let (ping, already_authorized) =
            Sessions::observe_and_check_auth(sessions, &origin).await?;
        if started.profile.node_id.as_deref() != Some(&ping.node_id)
            || started.profile.fingerprint.as_deref() != Some(&ping.fingerprint)
        {
            return Err(HostError::FingerprintMismatch);
        }
        if started.boot_id != ping.boot_id {
            return Err(HostError::LocalStateChanged);
        }
        if let StartPlan::AuthorizedAttach { boot_id, .. }
        | StartPlan::ConfirmAttach { boot_id, .. } = plan
        {
            if ping.boot_id != *boot_id {
                return Err(HostError::LocalStateChanged);
            }
        }
        let paired = if already_authorized {
            false
        } else {
            if matches!(plan, StartPlan::AuthorizedAttach { .. }) {
                return Err(HostError::LocalStateChanged);
            }
            let pairing = self.supervisor.pairing(&p, &origin, &ping.boot_id).await?;
            if pairing.node_id != ping.node_id || pairing.fingerprint != ping.fingerprint {
                return Err(HostError::FingerprintMismatch);
            }
            sessions.lock().await.exchange(pairing, &origin).await?;
            true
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
    pub async fn plan_stop(&self, id: &str) -> Result<StopPlan> {
        let p = self.registry.lock().profile(id)?;
        let detail = self.supervisor.probe_detail(&p).await?;
        let snap = detail.snapshot;
        match snap.state.as_str() {
            "running" => {
                if !snap.can_graceful_stop {
                    return Ok(StopPlan::UnsupportedLegacy);
                }
                let (Some(origin), Some(node_id), Some(boot_id), Some(control_digest)) = (
                    snap.origin,
                    snap.node_id,
                    detail.boot_id,
                    detail.control_digest,
                ) else {
                    return Ok(StopPlan::UnsupportedLegacy);
                };
                let pid_note = snap
                    .pid
                    .map(|pid| format!("\n进程 PID：{pid}"))
                    .unwrap_or_default();
                Ok(StopPlan::ConfirmStop {
                    title: "停止本机 Pakka 实例".into(),
                    message: format!(
                        "确定优雅停止本机 Pakka 实例「{}」？\n\n监听地址：{origin}{pid_note}\n数据目录：{}\n正在运行的任务将安全收尾并关闭。",
                        p.name, p.pakka_home
                    ),
                    pakka_home: p.pakka_home,
                    target: StopTarget::Running {
                        origin,
                        node_id,
                        boot_id,
                        control_digest,
                    },
                })
            }
            "opening" => {
                let Some(control_digest) = detail.control_digest else {
                    return Ok(StopPlan::UnsupportedLegacy);
                };
                Ok(StopPlan::ConfirmStop {
                    title: "停止本机 Pakka 实例".into(),
                    message: format!(
                        "确定优雅停止正在启动的本机 Pakka 实例「{}」？\n\n数据目录：{}\n正在初始化的实例将安全收尾并关闭。",
                        p.name, p.pakka_home
                    ),
                    pakka_home: p.pakka_home,
                    target: StopTarget::Opening { control_digest },
                })
            }
            "stopping" => Ok(StopPlan::ConfirmStop {
                title: "等待本机 Pakka 实例停止".into(),
                message: format!(
                    "本机 Pakka 实例「{}」正在停止，是否继续等待其完成关闭？\n\n数据目录：{}",
                    p.name, p.pakka_home
                ),
                pakka_home: p.pakka_home,
                target: StopTarget::Stopping {
                    origin: snap.origin,
                    control_digest: detail.control_digest,
                },
            }),
            _ => Ok(StopPlan::AlreadyStopped {
                pakka_home: p.pakka_home,
            }),
        }
    }
    pub async fn execute_stop(&self, id: &str, plan: &StopPlan) -> Result<LocalProfileSnapshot> {
        let lock = self.lock(id);
        let _guard = lock.lock().await;
        match plan {
            StopPlan::UnsupportedLegacy => Err(HostError::LocalStopUnsupported),
            StopPlan::AlreadyStopped { pakka_home } => {
                let p = self.registry.lock().profile(id)?;
                if !same_home(&p.pakka_home, pakka_home) {
                    return Err(HostError::LocalStateChanged);
                }
                let snap = self.supervisor.probe(&p).await?;
                if matches!(snap.state.as_str(), "opening" | "running" | "stopping") {
                    return Err(HostError::LocalStateChanged);
                }
                Ok(snap)
            }
            StopPlan::ConfirmStop {
                pakka_home, target, ..
            } => {
                let p = self.registry.lock().profile(id)?;
                if !same_home(&p.pakka_home, pakka_home) {
                    return Err(HostError::LocalStateChanged);
                }
                self.supervisor.stop_target(&p, target).await
            }
        }
    }
    #[cfg(test)]
    pub async fn stop(&self, id: &str) -> Result<LocalProfileSnapshot> {
        let plan = self.plan_stop(id).await?;
        self.execute_stop(id, &plan).await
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
        boot_id: String,
    },
    ConfirmAttach {
        title: String,
        message: String,
        pakka_home: String,
        origin: String,
        node_id: String,
        boot_id: String,
    },
    ConfirmWaitOpening {
        title: String,
        message: String,
        pakka_home: String,
        control_digest: [u8; 32],
    },
    ConfirmSpawn {
        title: String,
        message: String,
        pakka_home: String,
        expected_needs_init: bool,
        writer_target: Option<Box<WriterTarget>>,
        allow_stopping_drain: bool,
        initial_cwd: Option<String>,
    },
    ImmediateReject {
        pakka_home: String,
        reason: HostError,
    },
}
impl StartPlan {
    pub fn pakka_home(&self) -> &str {
        match self {
            Self::AuthorizedAttach { pakka_home, .. }
            | Self::ConfirmAttach { pakka_home, .. }
            | Self::ConfirmWaitOpening { pakka_home, .. }
            | Self::ConfirmSpawn { pakka_home, .. }
            | Self::ImmediateReject { pakka_home, .. } => pakka_home,
        }
    }
    pub fn prompt(&self) -> Option<(&str, &str)> {
        match self {
            Self::ConfirmAttach { title, message, .. }
            | Self::ConfirmWaitOpening { title, message, .. }
            | Self::ConfirmSpawn { title, message, .. } => Some((title, message)),
            Self::AuthorizedAttach { .. } | Self::ImmediateReject { .. } => None,
        }
    }
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StopPlan {
    AlreadyStopped {
        pakka_home: String,
    },
    UnsupportedLegacy,
    ConfirmStop {
        title: String,
        message: String,
        pakka_home: String,
        target: StopTarget,
    },
}
impl StopPlan {
    pub fn prompt(&self) -> Option<(&str, &str)> {
        match self {
            Self::ConfirmStop { title, message, .. } => Some((title, message)),
            Self::AlreadyStopped { .. } | Self::UnsupportedLegacy => None,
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
