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
use tokio::sync::watch;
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

pub struct Sessions {
    path: PathBuf,
    pins: PinRegistry,
    vault: DeviceVault,
    bindings: BTreeMap<String, (String, watch::Sender<()>)>,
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
        Ok(Self {
            path,
            pins,
            #[cfg(windows)]
            vault: DeviceVault::for_windows_user(dir.join("device-logins-v1.dpapi")),
            #[cfg(not(windows))]
            vault: DeviceVault::default(),
            bindings: BTreeMap::new(),
            http: NativeTransport::new()?,
        })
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
        self.bindings.remove(id);
        self.vault.revoke_token(id)
    }
    pub fn forget(&mut self, id: &str, expected: &str) -> Result<()> {
        let mut pins = self.pins.clone();
        pins.forget(id, expected)?;
        self.revoke(id)?;
        self.save(pins)
    }
    pub async fn ping(
        &mut self,
        endpoint: &str,
        node_id: Option<&str>,
    ) -> Result<(GuiNodePingResponse, PinStatus)> {
        let ep = origin(endpoint)?;
        let check = async {
            let p = self.http.ping(&ep).await?;
            let mut pins = self.pins.clone();
            let status = pins.observe(&p, None, &ep, now_ms())?;
            if status != PinStatus::VerifiedMatch || self.pins.at_endpoint(&ep).is_none() {
                self.save(pins)?
            }
            Ok((p, status))
        }
        .await;
        if matches!(
            check,
            Err(HostError::InvalidPing | HostError::FingerprintMismatch)
        ) {
            if let Some(pin) = self.pins.at_endpoint(&ep) {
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
            .is_some_and(|pin| pin.approved_endpoints.contains(&ep));
        if node_id.is_some() {
            if self.vault.get_valid_token(&p.node_id, now_ms())?.is_none() {
                return Err(HostError::Unauthenticated);
            }
            if !approved {
                return Err(HostError::EndpointNotApproved);
            }
            self.bindings
                .entry(p.node_id.clone())
                .or_insert_with(|| (ep.clone(), watch::channel(()).0));
        }
        if approved {
            if let Some((active, _)) = self.bindings.get_mut(&p.node_id) {
                active.clone_from(&ep);
            }
        }
        Ok((p, status))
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
            .insert(pair.node_id, (ep, watch::channel(()).0));
        Ok(())
    }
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
}
