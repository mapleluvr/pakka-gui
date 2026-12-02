use pakka_gui_host_core::{
    error::{now_ms, HostError, Result},
    pairing::{origin, Pairing},
    share_inbox::{ShareInbox, SharedCaptureItem},
    tofu::{GuiNodePingResponse, PinRegistry, PinStatus},
    transport::{AuthorizedRelay, NativeTransport},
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
                received_at_ms: now_ms(),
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
        if url.scheme() != "pakka"
            || url.host_str() != Some("share")
            || url.as_str().len() > 16384
            || url.fragment().is_some()
        {
            return;
        }
        let fields: BTreeMap<_, _> = url.query_pairs().collect();
        let get = |k: &str| fields.get(k).map(|s| s.to_string());
        let url = get("url").filter(|s| {
            tauri::Url::parse(s).is_ok_and(|u| {
                matches!(u.scheme(), "http" | "https")
                    && u.username().is_empty()
                    && u.password().is_none()
            })
        });
        let text = get("text");
        if text.is_none() && url.is_none() {
            return;
        }
        self.inbox.push(SharedCaptureItem {
            id: Uuid::new_v4().to_string(),
            received_at_ms: now_ms(),
            title: get("title"),
            text,
            url,
            target_hint: get("targetHint"),
        });
    }
}
pub struct Sessions {
    path: PathBuf,
    pins: PinRegistry,
    vault: MemoryVault,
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
            vault: MemoryVault::default(),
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
    pub async fn ping(&mut self, endpoint: &str) -> Result<(GuiNodePingResponse, PinStatus)> {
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
        check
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
        let p = self.http.exchange(&pair, &ep, &self.vault).await?;
        let mut pins = self.pins.clone();
        if let Err(e) = pins
            .observe(&p, Some(&pair.fingerprint), &ep, now_ms())
            .and_then(|_| self.save(pins))
        {
            self.revoke(&p.node_id)?;
            return Err(e);
        }
        self.bindings
            .insert(pair.node_id, (ep, watch::channel(()).0));
        Ok(())
    }
    pub async fn relay(&mut self, id: &str) -> Result<(AuthorizedRelay, watch::Receiver<()>)> {
        let (ep, watch) = self.bindings.get(id).ok_or(HostError::Unauthenticated)?;
        let ep = ep.clone();
        let watch = watch.subscribe();
        let (p, _) = self.ping(&ep).await?;
        if p.node_id != id {
            return Err(HostError::FingerprintMismatch);
        }
        Ok((self.http.authorized(&ep, id, &self.vault)?, watch))
    }
}
