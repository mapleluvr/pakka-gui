pub use crate::error::HostError;
use crate::error::Result;
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use ed25519_dalek::{pkcs8::DecodePublicKey, Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuiNodePingResponse {
    pub kind: String,
    pub schema: u8,
    pub node_id: String,
    pub boot_id: String,
    pub server_id: String,
    pub display_name: String,
    pub public_key: String,
    pub fingerprint: String,
    pub timestamp: u64,
    pub signature: String,
    #[serde(deserialize_with = "deserialize_object")]
    pub protocol: PingProtocol,
    #[serde(deserialize_with = "deserialize_object")]
    pub summary: PingSummary,
}
// Serde's derived struct visitor also accepts positional arrays. Require a map
// at the wire boundary, then delegate field and duplicate-key checks to T.
fn deserialize_object<'de, D, T>(deserializer: D) -> std::result::Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    use serde::de::{value::MapAccessDeserializer, MapAccess, Visitor};
    use std::{fmt, marker::PhantomData};

    struct Object<T>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for Object<T> {
        type Value = T;

        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("a JSON object")
        }

        fn visit_map<A: MapAccess<'de>>(self, map: A) -> std::result::Result<T, A::Error> {
            T::deserialize(MapAccessDeserializer::new(map))
        }
    }
    deserializer.deserialize_map(Object(PhantomData))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PingProtocol {
    pub pocket_version: u32,
    pub pocket_min: u32,
    pub pocket_max: u32,
    pub webui_service_api: u32,
    pub extension_rpc_api: u32,
    pub ui_api_supported: Vec<u32>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PingSummary {
    pub personal_mode: bool,
    pub extension_count: u32,
}
pub fn verify_ping_signature(
    p: &GuiNodePingResponse,
    expected: Option<&str>,
    now_ms: u64,
) -> Result<()> {
    use HostError::*;
    if p.timestamp.abs_diff(now_ms) > 300_000 {
        return Err(InvalidPing);
    }
    if expected.is_some_and(|fp| fp != p.fingerprint) {
        return Err(FingerprintMismatch);
    }
    if p.kind != "pakka.node.ping"
        || p.schema != 1
        || p.boot_id.is_empty()
        || p.boot_id.len() > 128
        || p.boot_id.chars().any(char::is_control)
    {
        return Err(InvalidPing);
    }
    let der = STANDARD.decode(&p.public_key).map_err(|_| InvalidPing)?;
    let key = VerifyingKey::from_public_key_der(&der).map_err(|_| InvalidPing)?;
    let digest = Sha256::digest(&der);
    if p.fingerprint != format!("ed25519-sha256:{digest:x}")
        || p.node_id != format!("node_{}", URL_SAFE_NO_PAD.encode(&digest[..16]))
    {
        return Err(FingerprintMismatch);
    }
    let sig = URL_SAFE_NO_PAD
        .decode(&p.signature)
        .map_err(|_| InvalidPing)?;
    key.verify_strict(
        format!(
            "pakka-ping-v1\n{}\n{}\n{}",
            p.node_id, p.boot_id, p.timestamp
        )
        .as_bytes(),
        &Signature::from_slice(&sig).map_err(|_| InvalidPing)?,
    )
    .map_err(|_| InvalidPing)
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinnedNode {
    pub node_id: String,
    pub fingerprint: String,
    pub public_key_spki_base64: String,
    pub pinned_at: u64,
    pub alias: String,
    pub endpoints: Vec<String>,
    // Legacy pins stored observed origins directly in endpoints.
    #[serde(default)]
    observed_endpoints: Vec<String>,
    #[serde(default)]
    pub approved_endpoints: Vec<String>,
    pub boot_id: String,
}
#[derive(Debug, PartialEq, Eq, Serialize)]
pub enum PinStatus {
    FirstPin,
    VerifiedMatch,
    VerifiedReboot,
}
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(from = "BTreeMap<String, PinnedNode>")]
pub struct PinRegistry(BTreeMap<String, PinnedNode>);
impl From<BTreeMap<String, PinnedNode>> for PinRegistry {
    fn from(mut pins: BTreeMap<String, PinnedNode>) -> Self {
        for pin in pins.values_mut() {
            if pin.observed_endpoints.is_empty() {
                pin.observed_endpoints.clone_from(&pin.endpoints);
                // Legacy approved_endpoints could come from an unsigned URI. The next
                // exchange or explicit approval establishes a fresh bearer allowlist.
                pin.approved_endpoints.clear();
            }
        }
        Self(pins)
    }
}
impl PinRegistry {
    pub fn at_endpoint(&self, endpoint: &str) -> Option<&PinnedNode> {
        self.0.values().find(|p| {
            p.observed_endpoints
                .iter()
                .chain(&p.approved_endpoints)
                .any(|ep| ep == endpoint)
        })
    }
    pub fn get(&self, id: &str) -> Option<&PinnedNode> {
        self.0.get(id)
    }
    pub fn known_endpoints(&self, id: &str) -> Vec<String> {
        self.0
            .get(id)
            .map(|p| {
                p.endpoints
                    .iter()
                    .chain(&p.observed_endpoints)
                    .chain(&p.approved_endpoints)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }
    pub fn set_approved(&mut self, id: &str, endpoints: Vec<String>) -> Result<()> {
        if endpoints.len() > 64
            || endpoints
                .iter()
                .any(|ep| self.at_endpoint(ep).is_some_and(|p| p.node_id != id))
        {
            return Err(HostError::InvalidInput);
        }
        self.0
            .get_mut(id)
            .ok_or(HostError::InvalidInput)?
            .approved_endpoints = endpoints;
        Ok(())
    }
    pub fn finish_pair(
        &mut self,
        id: &str,
        endpoint: String,
        candidates: Vec<String>,
    ) -> Result<()> {
        self.set_approved(id, vec![endpoint])?;
        let pin = self.0.get_mut(id).ok_or(HostError::InvalidInput)?;
        pin.endpoints = candidates;
        Ok(())
    }
    pub fn forget(&mut self, id: &str, expected: &str) -> Result<()> {
        if self.get(id).is_none_or(|p| p.fingerprint != expected) {
            return Err(HostError::FingerprintMismatch);
        }
        self.0.remove(id);
        Ok(())
    }
    pub fn observe(
        &mut self,
        p: &GuiNodePingResponse,
        expected: Option<&str>,
        endpoint: &str,
        now_ms: u64,
    ) -> Result<PinStatus> {
        let endpoint = crate::pairing::origin(endpoint)?;
        verify_ping_signature(p, expected, now_ms)?;
        if self
            .at_endpoint(&endpoint)
            .is_some_and(|pin| pin.fingerprint != p.fingerprint)
        {
            return Err(HostError::FingerprintMismatch);
        }
        if let Some(pin) = self.0.get_mut(&p.node_id) {
            if pin.fingerprint != p.fingerprint {
                return Err(HostError::FingerprintMismatch);
            }
            let reboot = pin.boot_id != p.boot_id;
            pin.boot_id.clone_from(&p.boot_id);
            let observed = &mut pin.observed_endpoints;
            if !observed.contains(&endpoint) && observed.len() < 8 {
                observed.push(endpoint.clone());
            }
            if !pin.endpoints.contains(&endpoint) && pin.endpoints.len() < 8 {
                pin.endpoints.push(endpoint);
            }
            return Ok(if reboot {
                PinStatus::VerifiedReboot
            } else {
                PinStatus::VerifiedMatch
            });
        }
        self.0.insert(
            p.node_id.clone(),
            PinnedNode {
                node_id: p.node_id.clone(),
                fingerprint: p.fingerprint.clone(),
                public_key_spki_base64: p.public_key.clone(),
                pinned_at: now_ms,
                alias: p.display_name.clone(),
                observed_endpoints: vec![endpoint.clone()],
                approved_endpoints: vec![],
                endpoints: vec![endpoint],
                boot_id: p.boot_id.clone(),
            },
        );
        Ok(PinStatus::FirstPin)
    }
}
