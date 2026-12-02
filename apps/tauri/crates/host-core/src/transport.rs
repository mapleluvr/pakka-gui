pub use crate::error::HostError;
use crate::{
    error::{now_ms, Result},
    pairing::{origin, Pairing},
    tofu::{verify_ping_signature, GuiNodePingResponse},
    vault::{CredentialVault, Secret},
};
use reqwest::{redirect::Policy, Client, Method, Response, Url};
use serde::{Deserialize, Serialize};
use std::time::Duration;
pub const JSON_CAP: usize = 8 << 20;
pub const ASSET_CAP: usize = 32 << 20;
const DEADLINE: Duration = Duration::from_secs(30);
#[derive(Clone)]
pub struct NativeTransport(Client);
pub struct AuthorizedRelay {
    http: NativeTransport,
    origin: String,
    token: Secret,
}
#[derive(Serialize)]
pub struct Reply {
    pub status: u16,
    pub bytes: Vec<u8>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Issued {
    kind: String,
    node_id: String,
    fingerprint: String,
    session_token: String,
    expires_at: u64,
}
fn net(_: reqwest::Error) -> HostError {
    HostError::Transport
}
async fn bounded(mut response: Response, cap: usize) -> Result<Reply> {
    if response.content_length().is_some_and(|n| n > cap as u64) {
        return Err(HostError::TooLarge);
    }
    let status = response.status().as_u16();
    let mut bytes = vec![];
    while let Some(chunk) = response.chunk().await.map_err(net)? {
        if chunk.len() > cap - bytes.len() {
            return Err(HostError::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Reply { status, bytes })
}
fn success(r: Response) -> Result<Response> {
    if r.status().is_success() {
        Ok(r)
    } else {
        Err(HostError::Http(r.status().as_u16()))
    }
}
impl NativeTransport {
    pub fn new() -> Result<Self> {
        Ok(Self(
            Client::builder()
                .redirect(Policy::none())
                .no_proxy()
                .retry(reqwest::retry::never())
                .connect_timeout(Duration::from_secs(5))
                .read_timeout(DEADLINE)
                .build()
                .map_err(net)?,
        ))
    }
    pub async fn ping(&self, endpoint: &str) -> Result<GuiNodePingResponse> {
        let response = self
            .0
            .get(format!("{}/pakka-webui/ping", origin(endpoint)?))
            .timeout(DEADLINE)
            .send()
            .await
            .map_err(net)?;
        let r = bounded(success(response)?, 16 << 10).await?;
        let ping = serde_json::from_slice(&r.bytes).map_err(|_| HostError::InvalidPing)?;
        verify_ping_signature(&ping, None)?;
        Ok(ping)
    }
    /// Performs the identity check at the selected URI origin before consuming its
    /// one-time code. The session secret never becomes a serializable IPC result.
    pub async fn exchange(
        &self,
        pair: &Pairing,
        endpoint: &str,
        vault: &dyn CredentialVault,
    ) -> Result<GuiNodePingResponse> {
        let endpoint = origin(endpoint)?;
        if !pair.endpoints.contains(&endpoint) {
            return Err(HostError::InvalidInput);
        }
        let ping = self.ping(&endpoint).await?;
        verify_ping_signature(&ping, Some(&pair.fingerprint))?;
        if ping.node_id != pair.node_id {
            return Err(HostError::FingerprintMismatch);
        }
        #[derive(Serialize)]
        struct Exchange<'a> {
            kind: &'static str,
            token: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            name: Option<&'a str>,
        }
        let body = serde_json::to_vec(&Exchange {
            kind: "pair",
            token: pair.token.expose(),
            name: pair.name.as_deref(),
        })
        .map_err(|_| HostError::InvalidInput)?;
        let response = self
            .0
            .post(format!("{endpoint}/pakka-webui/token-exchange"))
            .timeout(DEADLINE)
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await
            .map_err(net)?;
        let r = bounded(success(response)?, JSON_CAP).await?;
        let issued: Issued =
            serde_json::from_slice(&r.bytes).map_err(|_| HostError::InvalidInput)?;
        if issued.kind != "pakka.token.issued"
            || issued.fingerprint != pair.fingerprint
            || issued.node_id != pair.node_id
        {
            return Err(HostError::FingerprintMismatch);
        }
        if issued.expires_at <= now_ms() {
            return Err(HostError::Unauthenticated);
        }
        vault.store_token(
            &pair.node_id,
            Secret::new(issued.session_token),
            issued.expires_at,
        )?;
        Ok(ping)
    }
    /// Host passes the binding established at exchange, never a WebView-supplied request origin.
    pub fn authorized(
        &self,
        endpoint: &str,
        id: &str,
        vault: &dyn CredentialVault,
    ) -> Result<AuthorizedRelay> {
        Ok(AuthorizedRelay {
            http: self.clone(),
            origin: origin(endpoint)?,
            token: vault
                .get_valid_token(id, now_ms())?
                .ok_or(HostError::Unauthenticated)?,
        })
    }
}
impl AuthorizedRelay {
    fn target(&self, path: &str) -> Result<Url> {
        let pathname = path.split('?').next().unwrap_or_default();
        if !path.starts_with('/')
            || path.starts_with("//")
            || path.contains(['\\', '#'])
            || path.chars().any(char::is_control)
            || pathname.contains('%')
            || pathname.split('/').any(|s| s == ".." || s == ".")
            || pathname.trim_end_matches('/') == "/pakka-webui/token-exchange"
        {
            return Err(HostError::InvalidInput);
        }
        Url::parse(&format!("{}{path}", self.origin)).map_err(|_| HostError::InvalidInput)
    }
    fn get(&self, path: &str) -> Result<reqwest::RequestBuilder> {
        Ok(self
            .http
            .0
            .get(self.target(path)?)
            .bearer_auth(self.token.expose()))
    }
    pub async fn request(&self, method: &str, path: &str, body: Option<String>) -> Result<Reply> {
        if !matches!(method, "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD") {
            return Err(HostError::InvalidInput);
        }
        let mut request = self
            .http
            .0
            .request(
                Method::from_bytes(method.as_bytes()).map_err(|_| HostError::InvalidInput)?,
                self.target(path)?,
            )
            .bearer_auth(self.token.expose())
            .timeout(DEADLINE);
        if let Some(body) = body {
            if body.len() > JSON_CAP {
                return Err(HostError::TooLarge);
            }
            request = request
                .header("content-type", "application/json")
                .body(body)
        }
        bounded(request.send().await.map_err(net)?, JSON_CAP).await
    }
    pub async fn asset(&self, path: &str) -> Result<Reply> {
        bounded(
            self.get(path)?
                .timeout(DEADLINE)
                .send()
                .await
                .map_err(net)?,
            ASSET_CAP,
        )
        .await
    }
    /// Forward incremental UTF-8 bytes unchanged; packet boundaries are not event boundaries.
    pub async fn stream(
        &self,
        path: &str,
        mut send: impl FnMut(&[u8]) -> Result<()>,
    ) -> Result<()> {
        let mut r = success(
            self.get(path)?
                .header("accept", "text/event-stream")
                .send()
                .await
                .map_err(net)?,
        )?;
        if !r
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .is_some_and(|v| v.trim().eq_ignore_ascii_case("text/event-stream"))
        {
            return Err(HostError::InvalidInput);
        }
        while let Some(chunk) = r.chunk().await.map_err(net)? {
            send(&chunk)?
        }
        Ok(())
    }
}
