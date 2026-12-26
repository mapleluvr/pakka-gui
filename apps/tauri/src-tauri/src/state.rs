use pakka_gui_host_core::{
    error::{now_ms, HostError, Result},
    pairing::{origin, Pairing},
    share_inbox::{ShareInbox, SharedCaptureItem},
    tofu::{GuiNodePingResponse, PinRegistry, PinStatus},
    transport::{AuthorizedRelay, IdentityBinding, NativeTransport},
    vault::{CredentialVault, MemoryVault},
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, VecDeque},
    fs::{self, File},
    path::PathBuf,
};
use tokio::sync::{watch, Mutex as AsyncMutex};
use uuid::Uuid;

#[cfg(test)]
mod tests;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub id: String,
    node_id: String,
    fingerprint: String,
    endpoints: Vec<String>,
    name: Option<String>,
}
#[derive(Default)]
pub struct Captures {
    pending: VecDeque<(String, Pairing)>,
    inbox: ShareInbox,
}
impl Captures {
    pub fn prepare(&mut self, pair: Pairing, from_os: bool) -> Preview {
        let id = Uuid::new_v4().to_string();
        let preview = Preview {
            id: id.clone(),
            node_id: pair.node_id.clone(),
            fingerprint: pair.fingerprint.clone(),
            endpoints: pair.endpoints.clone(),
            name: pair.name.clone(),
        };
        if self.pending.len() == 32 {
            if let Some((old, _)) = self.pending.pop_front() {
                self.inbox.ack_share_item(&old)
            }
        }
        if from_os {
            self.inbox.push(SharedCaptureItem {
                id: id.clone(),
                received_at: now_ms(),
                files: vec![],
                title: pair.name.clone(),
                text: None,
                url: None,
                target_hint: Some(pair.node_id.clone()),
            })
        }
        self.pending.push_back((id, pair));
        preview
    }
    pub fn preview(&self, id: &str) -> Result<Preview> {
        let (_, p) = self
            .pending
            .iter()
            .find(|(i, _)| i == id)
            .ok_or(HostError::InvalidInput)?;
        Ok(Preview {
            id: id.into(),
            node_id: p.node_id.clone(),
            fingerprint: p.fingerprint.clone(),
            endpoints: p.endpoints.clone(),
            name: p.name.clone(),
        })
    }
    pub fn take(&mut self, id: &str) -> Result<Pairing> {
        let index = self
            .pending
            .iter()
            .position(|(i, _)| i == id)
            .ok_or(HostError::InvalidInput)?;
        self.inbox.ack_share_item(id);
        Ok(self.pending.remove(index).ok_or(HostError::InvalidInput)?.1)
    }
    pub fn drain(&self) -> Vec<SharedCaptureItem> {
        self.inbox.drain()
    }
    pub fn ack(&mut self, id: &str) {
        self.inbox.ack_share_item(id);
        self.pending.retain(|(i, _)| i != id)
    }
    pub fn capture(&mut self, url: tauri::Url) {
        if let Ok(pair) = Pairing::parse(url.as_str()) {
            self.prepare(pair, true);
            return;
        }
        if let Some(item) =
            SharedCaptureItem::from_share_uri(&url, Uuid::new_v4().to_string(), now_ms())
        {
            self.inbox.push(item);
        }
    }
}
#[cfg(windows)]
use pakka_gui_host_core::vault::EncryptedFileVault as DeviceVault;
#[cfg(not(windows))]
use pakka_gui_host_core::vault::MemoryVault as DeviceVault;

struct PingSnapshot {
    ep: String,
    node_id: Option<String>,
    started_gen: u64,
    ep_gen: u64,
    node_gen: Option<u64>,
    pinned_before: Option<(String, u64)>,
    binding_watch: Option<watch::Receiver<()>>,
}

pub struct Sessions {
    path: PathBuf,
    pins: PinRegistry,
    vault: DeviceVault,
    management_vault: DeviceVault,
    management: BTreeMap<String, pakka_gui_host_core::management::ManagementBinding>,
    bindings: BTreeMap<String, (String, watch::Sender<()>)>,
    next_gen: u64,
    floor_gen: u64,
    node_gen: BTreeMap<String, u64>,
    endpoint_gen: BTreeMap<String, u64>,
    http: NativeTransport,
}
impl Sessions {
    pub fn open(dir: PathBuf) -> Result<Self> {
        fs::create_dir_all(&dir).map_err(|_| HostError::Vault)?;
        let path = dir.join("pins-v1.json");
        let pins = match File::open(&path) {
            Ok(file) => serde_json::from_reader(file).map_err(|_| HostError::Vault)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => PinRegistry::default(),
            Err(_) => return Err(HostError::Vault),
        };
        let management = match File::open(dir.join("management-bindings-v1.json")) {
            Ok(file) => serde_json::from_reader(file).map_err(|_| HostError::Vault)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
            Err(_) => return Err(HostError::Vault),
        };
        Ok(Self {
            path,
            pins,
            management,
            #[cfg(windows)]
            management_vault: DeviceVault::for_windows_user(dir.join("management-logins-v1.dpapi")),
            #[cfg(not(windows))]
            management_vault: DeviceVault::default(),
            #[cfg(windows)]
            vault: DeviceVault::for_windows_user(dir.join("device-logins-v1.dpapi")),
            #[cfg(not(windows))]
            vault: DeviceVault::default(),
            bindings: BTreeMap::new(),
            next_gen: 0,
            floor_gen: 0,
            node_gen: BTreeMap::new(),
            endpoint_gen: BTreeMap::new(),
            http: NativeTransport::new()?,
        })
    }
    fn node_generation(&self, id: &str) -> u64 {
        self.node_gen.get(id).copied().unwrap_or(self.floor_gen)
    }
    fn endpoint_generation(&self, ep: &str) -> u64 {
        self.endpoint_gen.get(ep).copied().unwrap_or(self.floor_gen)
    }
    fn record_mutation<'a>(
        &mut self,
        id: &str,
        extra_endpoints: impl IntoIterator<Item = &'a str>,
    ) {
        self.next_gen = self.next_gen.saturating_add(1);
        let gen = self.next_gen;
        if self.node_gen.len() >= 1024 || self.endpoint_gen.len() >= 1024 {
            self.floor_gen = gen;
            self.node_gen.clear();
            self.endpoint_gen.clear();
        }
        self.node_gen.insert(id.to_owned(), gen);
        if let Some((active_ep, _)) = self.bindings.get(id) {
            self.endpoint_gen.insert(active_ep.clone(), gen);
        }
        for ep in self.pins.known_endpoints(id) {
            self.endpoint_gen.insert(ep, gen);
        }
        for ep in extra_endpoints {
            self.endpoint_gen.insert(ep.to_owned(), gen);
        }
    }
    fn capture_ping_snapshot(&self, ep: &str, node_id: Option<&str>) -> PingSnapshot {
        let pinned_before = self
            .pins
            .at_endpoint(ep)
            .map(|p| (p.node_id.clone(), self.node_generation(&p.node_id)));
        let watch_target = node_id.or(pinned_before.as_ref().map(|(id, _)| id.as_str()));
        let binding_watch =
            watch_target.and_then(|id| self.bindings.get(id).map(|(_, tx)| tx.subscribe()));
        PingSnapshot {
            ep: ep.to_owned(),
            node_id: node_id.map(str::to_owned),
            started_gen: self.next_gen,
            ep_gen: self.endpoint_generation(ep),
            node_gen: node_id.map(|id| self.node_generation(id)),
            pinned_before,
            binding_watch,
        }
    }
    fn is_ping_stale(&self, snap: &PingSnapshot, observed: Option<&GuiNodePingResponse>) -> bool {
        if self.endpoint_generation(&snap.ep) != snap.ep_gen {
            return true;
        }
        if let (Some(id), Some(expected)) = (snap.node_id.as_deref(), snap.node_gen) {
            if self.node_generation(id) != expected {
                return true;
            }
        }
        if let Some((old_id, old_gen)) = &snap.pinned_before {
            if self.node_generation(old_id) != *old_gen {
                return true;
            }
        }
        if let Some(watch) = &snap.binding_watch {
            if watch.has_changed().is_err() {
                return true;
            }
        }
        if let Some(p) = observed {
            if self.node_generation(&p.node_id) > snap.started_gen {
                return true;
            }
        }
        if let Some(current_pin) = self.pins.at_endpoint(&snap.ep) {
            if self.node_generation(&current_pin.node_id) > snap.started_gen {
                return true;
            }
        }
        false
    }
    fn save(&mut self, pins: PinRegistry) -> Result<()> {
        let f = tempfile::NamedTempFile::new_in(self.path.parent().ok_or(HostError::Vault)?)
            .map_err(|_| HostError::Vault)?;
        serde_json::to_writer(&f, &pins).map_err(|_| HostError::Vault)?;
        f.as_file().sync_all().map_err(|_| HostError::Vault)?;
        f.persist(&self.path).map_err(|_| HostError::Vault)?;
        self.pins = pins;
        Ok(())
    }
    pub fn revoke(&mut self, id: &str) -> Result<()> {
        self.record_mutation(id, []);
        self.bindings.remove(id);
        self.management_vault.revoke_token(id)?;
        self.management.remove(id);
        self.vault.revoke_token(id)
    }
    pub fn forget(&mut self, id: &str, expected: &str) -> Result<()> {
        let mut pins = self.pins.clone();
        pins.forget(id, expected)?;
        self.record_mutation(id, []);
        self.revoke(id)?;
        self.save(pins)
    }
    fn apply_ping_result(
        &mut self,
        ep: &str,
        node_id: Option<&str>,
        ping_result: Result<GuiNodePingResponse>,
        update_active_binding: bool,
    ) -> Result<(GuiNodePingResponse, PinStatus)> {
        let check = (|| -> Result<(GuiNodePingResponse, PinStatus)> {
            let p = ping_result?;
            let mut pins = self.pins.clone();
            let status = pins.observe(&p, None, ep, now_ms())?;
            if status != PinStatus::VerifiedMatch || self.pins.at_endpoint(ep).is_none() {
                self.save(pins)?
            }
            Ok((p, status))
        })();
        if matches!(
            check,
            Err(HostError::InvalidPing | HostError::FingerprintMismatch)
        ) {
            if let Some(pin) = self.pins.at_endpoint(ep) {
                let id = pin.node_id.clone();
                self.revoke(&id)?
            }
        }
        let (p, status) = check?;
        if let Some(id) = node_id {
            if p.node_id != id {
                self.revoke(id)?;
                return Err(HostError::FingerprintMismatch);
            }
        }
        let approved = self
            .pins
            .get(&p.node_id)
            .is_some_and(|pin| pin.approved_endpoints.contains(&ep.to_owned()));
        if node_id.is_some() {
            if self.vault.get_valid_token(&p.node_id, now_ms())?.is_none() {
                return Err(HostError::Unauthenticated);
            }
            if !approved {
                return Err(HostError::EndpointNotApproved);
            }
            self.bindings
                .entry(p.node_id.clone())
                .or_insert_with(|| (ep.to_owned(), watch::channel(()).0));
        }
        if update_active_binding && approved {
            if let Some((active, _)) = self.bindings.get_mut(&p.node_id) {
                active.clone_from(&ep.to_owned());
            }
        }
        Ok((p, status))
    }
    pub async fn ping(
        &mut self,
        endpoint: &str,
        node_id: Option<&str>,
    ) -> Result<(GuiNodePingResponse, PinStatus)> {
        let ep = origin(endpoint)?;
        let ping_result = self.http.ping(&ep).await;
        self.apply_ping_result(&ep, node_id, ping_result, true)
    }
    pub async fn ping_shared(
        sessions: &AsyncMutex<Self>,
        endpoint: &str,
        node_id: Option<&str>,
    ) -> Result<(GuiNodePingResponse, PinStatus)> {
        let ep = origin(endpoint)?;
        let (http, snap) = {
            let guard = sessions.lock().await;
            (
                guard.http.clone(),
                guard.capture_ping_snapshot(&ep, node_id),
            )
        };
        let ping_result = http.ping(&ep).await;
        let mut guard = sessions.lock().await;
        if guard.is_ping_stale(&snap, ping_result.as_ref().ok()) {
            return Err(if node_id.is_some() {
                HostError::Unauthenticated
            } else {
                HostError::LocalStateChanged
            });
        }
        guard.apply_ping_result(&ep, node_id, ping_result, true)
    }
    /// Perform ONE signed ping without holding the sessions mutex across network I/O,
    /// then observe the pin and check whether the node/endpoint already holds a valid login.
    pub async fn observe_and_check_auth(
        sessions: &AsyncMutex<Self>,
        endpoint: &str,
    ) -> Result<(GuiNodePingResponse, bool)> {
        let ep = origin(endpoint)?;
        let (http, snap) = {
            let guard = sessions.lock().await;
            (guard.http.clone(), guard.capture_ping_snapshot(&ep, None))
        };
        let ping_result = http.ping(&ep).await;
        let mut guard = sessions.lock().await;
        if guard.is_ping_stale(&snap, ping_result.as_ref().ok()) {
            return Err(HostError::LocalStateChanged);
        }
        let (p, _) = guard.apply_ping_result(&ep, None, ping_result, true)?;
        let approved = guard
            .pins
            .get(&p.node_id)
            .is_some_and(|pin| pin.approved_endpoints.contains(&ep));
        let has_token = guard.vault.get_valid_token(&p.node_id, now_ms())?.is_some();
        let authorized = approved && has_token;
        if authorized {
            guard
                .bindings
                .entry(p.node_id.clone())
                .or_insert_with(|| (ep.clone(), watch::channel(()).0))
                .0
                .clone_from(&ep);
        }
        Ok((p, authorized))
    }
    pub async fn approve_endpoint(&mut self, id: &str, endpoint: &str) -> Result<()> {
        let ep = origin(endpoint)?;
        let pin = self.pins.get(id).ok_or(HostError::Unauthenticated)?;
        let mut approved = pin.approved_endpoints.clone();
        let fingerprint = pin.fingerprint.clone();
        let (p, _) = self.ping(&ep, None).await?;
        if p.node_id != id || p.fingerprint != fingerprint {
            self.revoke(id)?;
            return Err(HostError::FingerprintMismatch);
        }
        let mut pins = self.pins.clone();
        pins.observe(&p, Some(&fingerprint), &ep, now_ms())?;
        if !approved.contains(&ep) {
            approved.push(ep);
        }
        pins.set_approved(id, approved)?;
        self.save(pins)
    }
    pub fn store_management(
        &mut self,
        id: &str,
        grant: pakka_gui_host_core::management::ManagementGrant,
    ) -> Result<()> {
        self.vault
            .get_valid_session(id, now_ms())?
            .ok_or(HostError::Unauthenticated)?;
        self.management_vault.revoke_token(id)?;
        let mut bindings = self.management.clone();
        bindings.insert(id.to_owned(), grant.binding.clone());
        let dir = self.path.parent().ok_or(HostError::Vault)?;
        let file = tempfile::NamedTempFile::new_in(dir).map_err(|_| HostError::Vault)?;
        serde_json::to_writer(&file, &bindings).map_err(|_| HostError::Vault)?;
        file.as_file().sync_all().map_err(|_| HostError::Vault)?;
        file.persist(dir.join("management-bindings-v1.json"))
            .map_err(|_| HostError::Vault)?;
        self.management = bindings;
        self.management_vault
            .store_token(id, grant.token, grant.binding.expires_at)
    }
    pub fn management_binding(
        &self,
        id: &str,
    ) -> Result<pakka_gui_host_core::management::ManagementBinding> {
        self.management_vault
            .get_valid_token(id, now_ms())?
            .ok_or(HostError::Unauthenticated)?;
        self.management
            .get(id)
            .cloned()
            .ok_or(HostError::Unauthenticated)
    }
    pub async fn management_request(
        &self,
        id: &str,
        body: serde_json::Value,
    ) -> Result<serde_json::Value> {
        self.management_binding(id)?
            .request(id, &self.management_vault, body)
            .await
    }
    pub async fn exchange(&mut self, pair: Pairing, endpoint: &str) -> Result<()> {
        let ep = origin(endpoint)?;
        if self
            .pins
            .get(&pair.node_id)
            .or_else(|| self.pins.at_endpoint(&ep))
            .is_some_and(|pin| pin.fingerprint != pair.fingerprint)
            || self
                .pins
                .at_endpoint(&ep)
                .is_some_and(|pin| pin.node_id != pair.node_id)
        {
            return Err(HostError::FingerprintMismatch);
        }
        // Publish the new bearer only after its approved destinations are durable.
        let staged = MemoryVault::default();
        let p = self.http.exchange(&pair, &ep, &staged).await?;
        let issued = staged
            .get_valid_session(&p.node_id, now_ms())?
            .ok_or(HostError::Unauthenticated)?;
        let mut pins = self.pins.clone();
        pins.observe(&p, Some(&pair.fingerprint), &ep, now_ms())?;
        pins.finish_pair(&p.node_id, ep.clone(), pair.endpoints)?;
        self.revoke(&p.node_id)?;
        self.save(pins)?;
        self.vault
            .store_token(&p.node_id, issued.secret, issued.expires_at_ms)?;
        self.bindings
            .insert(pair.node_id, (ep.clone(), watch::channel(()).0));
        self.record_mutation(&p.node_id, std::iter::once(ep.as_str()));
        Ok(())
    }
    #[cfg(test)]
    pub async fn relay(
        &mut self,
        id: &str,
        identity: Option<IdentityBinding>,
    ) -> Result<(AuthorizedRelay, watch::Receiver<()>)> {
        let (ep, watch) = self.bindings.get(id).ok_or(HostError::Unauthenticated)?;
        let ep = ep.clone();
        let watch = watch.subscribe();
        let (p, _) = self.ping(&ep, None).await?;
        if p.node_id != id {
            return Err(HostError::FingerprintMismatch);
        }
        let relay = self
            .http
            .authorized(&ep, id, &self.vault)?
            .with_identity(identity.unwrap_or_default())?;
        Ok((relay, watch))
    }
    /// Concurrent-safe relay preparation: performs the mandatory signed GET /pakka-webui/ping
    /// without holding the global Sessions mutex across network I/O, then verifies the
    /// originating login binding is still active before mutating state or reading credentials.
    pub async fn relay_shared(
        sessions: &AsyncMutex<Self>,
        id: &str,
        identity: Option<IdentityBinding>,
    ) -> Result<(AuthorizedRelay, watch::Receiver<()>)> {
        let (ep, watch, snap, http) = {
            let guard = sessions.lock().await;
            let (ep, tx) = guard.bindings.get(id).ok_or(HostError::Unauthenticated)?;
            let ep = ep.clone();
            let watch = tx.subscribe();
            let snap = guard.capture_ping_snapshot(&ep, Some(id));
            (ep, watch, snap, guard.http.clone())
        };
        let ping_result = http.ping(&ep).await;
        let mut guard = sessions.lock().await;
        if watch.has_changed().is_err() || guard.is_ping_stale(&snap, ping_result.as_ref().ok()) {
            return Err(HostError::Unauthenticated);
        }
        let (p, _) = guard.apply_ping_result(&ep, None, ping_result, false)?;
        if p.node_id != id {
            return Err(HostError::FingerprintMismatch);
        }
        if watch.has_changed().is_err() {
            return Err(HostError::Unauthenticated);
        }
        let relay = guard
            .http
            .authorized(&ep, id, &guard.vault)?
            .with_identity(identity.unwrap_or_default())?;
        Ok((relay, watch))
    }
}
