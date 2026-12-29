use super::*;
use std::sync::atomic::{AtomicU64, Ordering};
static NEXT_PLAN: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpgradeOffer {
    pub token: String,
    pub preview: UpgradePreview,
}
#[derive(Clone)]
pub(super) struct PendingUpgrade {
    pub profile_id: String,
    pub plan: UpgradePlan,
    pub stop: StopPlan,
}
impl LocalState {
    pub async fn preview_upgrade(&self, id: &str, manifest: &Path) -> Result<UpgradeOffer> {
        let profile = self.registry.lock().profile(id)?;
        let config = self.registry.lock().config();
        let plan = preview_upgrade(&profile, &config, manifest).await?;
        let stop = self.plan_stop(id).await?;
        if matches!(stop, StopPlan::UnsupportedLegacy) {
            return Err(HostError::LocalStopUnsupported);
        }
        let token = NEXT_PLAN.fetch_add(1, Ordering::Relaxed).to_string();
        let mut plans = self.upgrade_plans.lock();
        if plans.len() >= 16 {
            return Err(HostError::TooLarge);
        }
        plans.retain(|_, p| p.profile_id != id);
        plans.insert(
            token.clone(),
            PendingUpgrade {
                profile_id: id.into(),
                plan: plan.clone(),
                stop,
            },
        );
        Ok(UpgradeOffer {
            token,
            preview: plan.preview,
        })
    }
    pub fn upgrade_prompt(&self, token: &str) -> Result<String> {
        let plans = self.upgrade_plans.lock();
        let pending = plans.get(token).ok_or(HostError::LocalStateChanged)?;
        let action = match &pending.stop {
            StopPlan::AlreadyStopped { .. } => "允许更新此已停止的本机 Pakka 实例？",
            StopPlan::ConfirmStop { .. } => "允许停止并更新此本机 Pakka 实例？",
            StopPlan::UnsupportedLegacy => return Err(HostError::LocalStopUnsupported),
        };
        Ok(format!("{action}\n\n数据目录：{}\n原 Session：{}\n固定发行：{}\n发行 ID：{}\n\n将执行冷备份与离线检查，再选择启动入口。更新后需重新启动原实例。",
            pending.plan.pakka_home, pending.plan.preview.session_id, pending.plan.preview.version, pending.plan.preview.release_id))
    }
    pub async fn apply_upgrade(&self, token: &str) -> Result<UpgradePreview> {
        // A confirmed token can start at most one attempt. Lost responses are unknown, never replayed.
        let pending = self
            .upgrade_plans
            .lock()
            .remove(token)
            .ok_or(HostError::LocalStateChanged)?;
        let lock = self.lock(&pending.profile_id);
        let _guard = lock.lock().await;
        let profile = self.registry.lock().profile(&pending.profile_id)?;
        if !same_home(&profile.pakka_home, &pending.plan.pakka_home) {
            return Err(HostError::LocalStateChanged);
        }
        let config = self.registry.lock().config();
        recheck_upgrade(&profile, &config, &pending.plan)
            .await
            .map_err(|_| HostError::UpgradeBeforeStop)?;
        match &pending.stop {
            StopPlan::ConfirmStop {
                pakka_home, target, ..
            } => {
                if !same_home(&profile.pakka_home, pakka_home) {
                    return Err(HostError::LocalStateChanged);
                }
                self.supervisor.stop_target(&profile, target).await?;
            }
            StopPlan::AlreadyStopped { pakka_home } => {
                if !same_home(&profile.pakka_home, pakka_home) {
                    return Err(HostError::LocalStateChanged);
                }
                let status = self.supervisor.probe(&profile).await?;
                if status.state != "stopped" {
                    return Err(HostError::MaintenanceBlocked);
                }
            }
            StopPlan::UnsupportedLegacy => return Err(HostError::LocalStopUnsupported),
        }
        let config = self.registry.lock().config();
        execute_upgrade(&profile, &config, &pending.plan).await
    }
}
