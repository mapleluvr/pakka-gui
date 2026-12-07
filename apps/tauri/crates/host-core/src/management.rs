use crate::{
    error::{HostError, Result},
    vault::{CredentialVault, Secret},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{redirect::Policy, Client, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{sync::Arc, time::Duration};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagementBinding {
    pub target_id: String,
    pub endpoint: String,
    pub certificate_sha256: String,
    pub certificate_pem: String,
    pub login_id: String,
    pub expires_at: u64,
}
pub struct ManagementGrant {
    pub binding: ManagementBinding,
    pub token: Secret,
}
impl ManagementGrant {
    pub fn decode(bytes: &[u8], expires_at: u64) -> Result<Self> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Wire {
            target_id: String,
            endpoint: String,
            certificate_sha256: String,
            certificate_pem: String,
            login_id: String,
            token: String,
        }
        let value: Wire = serde_json::from_slice(bytes).map_err(|_| HostError::InvalidInput)?;
        if value.token.len() != 43 || !crate::pairing::token_chars(&value.token) {
            return Err(HostError::InvalidInput);
        }
        let binding = ManagementBinding {
            target_id: value.target_id,
            endpoint: value.endpoint,
            certificate_sha256: value.certificate_sha256,
            certificate_pem: value.certificate_pem,
            login_id: value.login_id,
            expires_at,
        };
        binding.client()?;
        Ok(Self {
            binding,
            token: Secret::new(value.token),
        })
    }
}
#[derive(Debug)]
struct PinnedVerifier {
    inner: Arc<rustls::client::WebPkiServerVerifier>,
    digest: Vec<u8>,
}
impl rustls::client::danger::ServerCertVerifier for PinnedVerifier {
    fn verify_server_cert(
        &self,
        end: &rustls::pki_types::CertificateDer<'_>,
        intermediates: &[rustls::pki_types::CertificateDer<'_>],
        name: &rustls::pki_types::ServerName<'_>,
        ocsp: &[u8],
        now: rustls::pki_types::UnixTime,
    ) -> std::result::Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        if Sha256::digest(end.as_ref()).as_slice() != self.digest.as_slice() {
            return Err(rustls::Error::General(
                "management certificate mismatch".into(),
            ));
        }
        self.inner
            .verify_server_cert(end, intermediates, name, ocsp, now)
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls12_signature(message, cert, dss)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls13_signature(message, cert, dss)
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}
impl ManagementBinding {
    pub fn client(&self) -> Result<Client> {
        let url = Url::parse(&self.endpoint).map_err(|_| HostError::InvalidInput)?;
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/host-management"
            || url.query().is_some()
            || url.fragment().is_some()
            || self.target_id.is_empty()
            || self.target_id.len() > 128
            || self.login_id.is_empty()
            || self.login_id.len() > 128
        {
            return Err(HostError::InvalidInput);
        }
        let pem = self.certificate_pem.trim();
        let base64 = pem
            .strip_prefix("-----BEGIN CERTIFICATE-----")
            .and_then(|s| s.strip_suffix("-----END CERTIFICATE-----"))
            .ok_or(HostError::InvalidInput)?
            .split_whitespace()
            .collect::<String>();
        let der = STANDARD
            .decode(base64)
            .map_err(|_| HostError::InvalidInput)?;
        let digest = Sha256::digest(&der);
        if format!("{digest:x}") != self.certificate_sha256 {
            return Err(HostError::FingerprintMismatch);
        }
        let mut roots = rustls::RootCertStore::empty();
        roots
            .add(rustls::pki_types::CertificateDer::from(der))
            .map_err(|_| HostError::InvalidInput)?;
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let inner = rustls::client::WebPkiServerVerifier::builder_with_provider(
            Arc::new(roots),
            provider.clone(),
        )
        .build()
        .map_err(|_| HostError::InvalidInput)?;
        let tls = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|_| HostError::InvalidInput)?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(PinnedVerifier {
                inner,
                digest: digest.to_vec(),
            }))
            .with_no_client_auth();
        Client::builder()
            .use_preconfigured_tls(tls)
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .no_proxy()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| HostError::Transport)
    }
    pub async fn request(
        &self,
        node_id: &str,
        vault: &dyn CredentialVault,
        mut body: serde_json::Value,
    ) -> Result<serde_json::Value> {
        let now = crate::error::now_ms();
        if self.expires_at <= now {
            return Err(HostError::Unauthenticated);
        }
        let secret = vault
            .get_valid_token(node_id, now)?
            .ok_or(HostError::Unauthenticated)?;
        let object = body.as_object_mut().ok_or(HostError::InvalidInput)?;
        if object.contains_key("targetId")
            || object
                .keys()
                .any(|k| !["op", "requestId", "releaseId", "loginId"].contains(&k.as_str()))
        {
            return Err(HostError::InvalidInput);
        }
        object.insert("targetId".into(), self.target_id.clone().into());
        let bytes = serde_json::to_vec(&body).map_err(|_| HostError::InvalidInput)?;
        if bytes.len() > 4096 {
            return Err(HostError::TooLarge);
        }
        let mut response = self
            .client()?
            .post(&self.endpoint)
            .bearer_auth(secret.expose())
            .header("content-type", "application/json")
            .body(bytes)
            .send()
            .await
            .map_err(|_| HostError::Transport)?;
        if !response.status().is_success() {
            return Err(HostError::Http(response.status().as_u16()));
        }
        let mut bytes = vec![];
        while let Some(chunk) = response.chunk().await.map_err(|_| HostError::Transport)? {
            if bytes.len() + chunk.len() > 65536 {
                return Err(HostError::TooLarge);
            }
            bytes.extend(chunk);
        }
        serde_json::from_slice(&bytes).map_err(|_| HostError::InvalidInput)
    }
}
