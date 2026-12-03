use crate::{state::Sessions, AsyncMutex, HostError};
use pakka_gui_host_core::{error::Result, local_host::*};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::PathBuf, sync::Arc};
#[cfg(test)]
mod tests;

pub struct LocalState {
    pub registry: Mutex<LocalRegistry>,
    pub supervisor: LocalSupervisor,
    locks: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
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
        })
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
