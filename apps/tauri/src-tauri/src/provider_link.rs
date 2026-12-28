//! A login action references one notice, not a caller-provided URL or program.
use crate::{check_relay_args, safe, state::Sessions, Host, Ipc};
use pakka_gui_host_core::{error::HostError, transport::IdentityBinding};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{ipc::Request, AppHandle, State, Url};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProviderLink {
    flow_id: String,
    provider: String,
    kind: String,
    #[serde(rename = "type")]
    auth_type: String,
    event_index: usize,
    link_index: Option<usize>,
    digest: [u8; 32],
}

impl ProviderLink {
    fn resolve(&self, result: &Value, server: &str, request: &str) -> Option<Url> {
        let flow = &result["result"]["flow"];
        if result["version"] != 2
            || result["serverId"] != server
            || result["requestId"] != request
            || result["result"]["kind"] != "auth"
            || flow["id"] != self.flow_id
            || flow["provider"] != self.provider
            || flow["type"] != self.auth_type
            || !matches!(self.auth_type.as_str(), "oauth" | "api_key")
            || !matches!(flow["phase"].as_str(), Some("running" | "waiting"))
        {
            return None;
        }
        let events = flow["events"].as_array()?;
        let event = events.get(self.event_index)?;
        if event["type"] != self.kind
            || events
                .iter()
                .skip(self.event_index + 1)
                .any(|next| matches!(next["type"].as_str(), Some("auth_url" | "device_code")))
        {
            return None;
        }
        let raw = match (event["type"].as_str()?, self.link_index) {
            ("auth_url", None) => &event["url"],
            ("device_code", None) => &event["verificationUri"],
            ("info", Some(i)) => &event["links"].get(i)?["url"],
            _ => return None,
        }
        .as_str()?;
        let digest: [u8; 32] = Sha256::digest(raw.as_bytes()).into();
        let (scheme, authority_and_path) = raw.split_once("://")?;
        let url = Url::parse(raw).ok()?;
        (self.digest == digest
            && scheme.eq_ignore_ascii_case("https")
            && url.scheme() == "https"
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && !raw.contains(|c: char| c.is_control() || c.is_whitespace() || c == '\\')
            && authority_and_path
                .split(['/', '?', '#'])
                .next()
                .is_some_and(|s| !s.is_empty() && !s.contains('@')))
        .then_some(url)
    }
}

#[tauri::command]
pub(crate) async fn gui_open_provider_link(
    ipc: Request<'_>,
    app: AppHandle,
    host: State<'_, Host>,
    node_id: String,
    identity: IdentityBinding,
    link: ProviderLink,
) -> Ipc<()> {
    check_relay_args(&ipc, &["nodeId", "identity", "link"])?;
    let server = identity
        .server_id
        .clone()
        .ok_or_else(|| safe(HostError::InvalidInput))?;
    if identity.person_id.as_deref().is_none_or(str::is_empty)
        || server.is_empty()
        || link.flow_id.is_empty()
        || link.provider.is_empty()
    {
        return Err(safe(HostError::InvalidInput));
    }
    let (relay, mut binding) = Sessions::relay_shared(&host.sessions, &node_id, Some(identity))
        .await
        .map_err(safe)?;
    let request = uuid::Uuid::new_v4().to_string();
    let body = json!({
        "version": 2, "requestId": request,
        "command": {"op":"auth.state", "id":link.flow_id}
    })
    .to_string();
    let reply = tokio::select! {
        biased;
        _ = binding.changed() => return Err(safe(HostError::Unauthenticated)),
        reply = relay.request("POST", "/pakka-webui/provider-auth", Some(body)) => reply.map_err(safe)?,
    };
    let url = (reply.status == 200)
        .then(|| serde_json::from_slice(&reply.bytes).ok())
        .flatten()
        .and_then(|result| link.resolve(&result, &server, &request))
        .ok_or("PROVIDER_LINK_STALE")?;
    if !matches!(binding.has_changed(), Ok(false)) {
        return Err(safe(HostError::Unauthenticated));
    }
    // The dev-driver binary has no path to the system browser, even without a broker.
    #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
    let opened = {
        use tauri::Manager;
        match app.try_state::<crate::dev_driver::DialogBroker>() {
            Some(broker) => broker.provider_link(&url).await,
            None => false,
        }
    };
    #[cfg(not(all(windows, debug_assertions, feature = "dev-driver")))]
    let opened = {
        use tauri_plugin_opener::OpenerExt;
        app.opener().open_url(url.as_str(), None::<&str>).is_ok()
    };
    opened
        .then_some(())
        .ok_or_else(|| "PROVIDER_BROWSER_UNAVAILABLE".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(url: &str) -> (ProviderLink, Value) {
        let link = ProviderLink {
            flow_id: "f".into(),
            provider: "openai".into(),
            kind: "auth_url".into(),
            auth_type: "oauth".into(),
            event_index: 0,
            link_index: None,
            digest: Sha256::digest(url.as_bytes()).into(),
        };
        let result = json!({"version":2,"requestId":"r","serverId":"s","result":{"kind":"auth",
            "flow":{"id":"f","phase":"waiting","provider":"openai","type":"oauth",
            "events":[{"type":"auth_url","url":url}]}}});
        (link, result)
    }

    #[test]
    fn only_the_same_live_provider_notice_can_open() {
        let raw = "https://example.org/login?state=first&redirect_uri=http%3A%2F%2F127.0.0.1";
        let (mut link, mut current) = sample(raw);
        assert_eq!(link.resolve(&current, "s", "r").unwrap().as_str(), raw);
        for (path, value) in [
            ("/version", json!(1)),
            ("/serverId", json!("other")),
            ("/requestId", json!("old")),
            ("/result/kind", json!("updated")),
            ("/result/flow/id", json!("new")),
            ("/result/flow/type", json!("api_key")),
            ("/result/flow/provider", json!("other")),
            ("/result/flow/phase", json!("cancelled")),
            ("/result/flow/phase", json!("complete")),
            (
                "/result/flow/events/0/url",
                json!("https://example.org/login?state=next"),
            ),
        ] {
            let mut changed = current.clone();
            *changed.pointer_mut(path).unwrap() = value;
            assert!(link.resolve(&changed, "s", "r").is_none(), "{path}");
        }
        let event = &mut current["result"]["flow"]["events"][0];
        *event = json!({"type":"device_code","verificationUri":raw});
        assert!(link.resolve(&current, "s", "r").is_none());
        link.kind = "device_code".into();
        assert!(link.resolve(&current, "s", "r").is_some());
        current["result"]["flow"]["events"][0] = json!({"type":"info","links":[{"url":raw}]});
        assert!(link.resolve(&current, "s", "r").is_none());
        link.kind = "info".into();
        link.link_index = Some(0);
        assert!(link.resolve(&current, "s", "r").is_some());
        link.link_index = Some(1);
        assert!(link.resolve(&current, "s", "r").is_none());
    }

    #[test]
    fn a_new_notice_supersedes_the_old_destination() {
        let (link, mut current) = sample("https://example.org/previous");
        current["result"]["flow"]["events"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"auth_url","url":"https://example.org/new"}));
        assert!(link.resolve(&current, "s", "r").is_none());
    }

    #[test]
    fn an_exact_digest_is_insufficient_for_an_unsafe_target() {
        for raw in [
            "file:///tmp/x",
            "http://example.org",
            "pakka://pair",
            "javascript:alert(1)",
            "https://a:b@example.org",
            "https://@example.org",
            "https:\\example.org",
            "https://example.org/\nextra",
            "https:///example.org",
            "https:example.org",
            "https:example.org/?redirect=https://example.org",
        ] {
            let (link, result) = sample(raw);
            assert!(link.resolve(&result, "s", "r").is_none());
        }
    }
}
