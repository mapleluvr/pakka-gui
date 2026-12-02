mod state;
use pakka_gui_host_core::{
    error::HostError,
    pairing::Pairing,
    share_inbox::SharedCaptureItem,
    tofu::{GuiNodePingResponse, PinStatus},
    transport::{IdentityBinding, Reply},
};
use parking_lot::Mutex;
use state::{Captures, Preview, Sessions};
use std::collections::HashMap;
use tauri::{
    ipc::{Channel, InvokeBody, Request},
    Manager, State,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tokio::sync::{oneshot, Mutex as AsyncMutex};

struct Host {
    sessions: AsyncMutex<Sessions>,
    captures: Mutex<Captures>,
    streams: Mutex<HashMap<String, oneshot::Sender<()>>>,
}
type Ipc<T> = Result<T, String>;
fn safe(error: HostError) -> String {
    error.to_string()
}

#[tauri::command]
async fn gui_ping_node(
    host: State<'_, Host>,
    endpoint: String,
) -> Ipc<(GuiNodePingResponse, PinStatus)> {
    host.sessions
        .lock()
        .await
        .ping(&endpoint)
        .await
        .map_err(safe)
}
#[tauri::command]
fn gui_pair_uri_parse(
    host: State<'_, Host>,
    uri: Option<String>,
    id: Option<String>,
) -> Ipc<Preview> {
    let mut captures = host.captures.lock();
    match (uri, id) {
        (Some(uri), None) => Ok(captures.prepare(Pairing::parse(&uri).map_err(safe)?, false)),
        (None, Some(id)) => captures.preview(&id).map_err(safe),
        _ => Err(safe(HostError::InvalidInput)),
    }
}
#[tauri::command]
async fn gui_exchange_and_vault_token(
    host: State<'_, Host>,
    id: String,
    endpoint: String,
) -> Ipc<()> {
    let pair = host.captures.lock().take(&id).map_err(safe)?;
    host.sessions
        .lock()
        .await
        .exchange(pair, &endpoint)
        .await
        .map_err(safe)
}
// Tauri normally ignores extra command arguments. Reject unrecognized relay
// options at the IPC boundary as well as inside the identity object.
fn check_relay_args(ipc: &Request<'_>, keys: &[&str]) -> Ipc<()> {
    if ipc.headers().contains_key("authorization") || ipc.headers().contains_key("cookie") {
        return Err(safe(HostError::InvalidInput));
    }
    if let InvokeBody::Json(value) = ipc.body() {
        if value
            .as_object()
            .is_some_and(|args| args.keys().all(|k| keys.contains(&k.as_str())))
        {
            return Ok(());
        }
    }
    Err(safe(HostError::InvalidInput))
}

#[tauri::command]
async fn gui_native_request(
    ipc: Request<'_>,
    host: State<'_, Host>,
    node_id: String,
    method: String,
    path: String,
    body: Option<String>,
    identity: Option<IdentityBinding>,
) -> Ipc<Reply> {
    check_relay_args(&ipc, &["nodeId", "method", "path", "body", "identity"])?;
    let (relay, _) = host
        .sessions
        .lock()
        .await
        .relay(&node_id)
        .await
        .map_err(safe)?;
    relay
        .with_identity(identity.unwrap_or_default())
        .map_err(safe)?
        .request(&method, &path, body)
        .await
        .map_err(safe)
}
#[tauri::command]
async fn gui_native_fetch_asset(
    ipc: Request<'_>,
    host: State<'_, Host>,
    node_id: String,
    path: String,
) -> Ipc<Reply> {
    check_relay_args(&ipc, &["nodeId", "path"])?;
    let (relay, _) = host
        .sessions
        .lock()
        .await
        .relay(&node_id)
        .await
        .map_err(safe)?;
    relay.asset(&path).await.map_err(safe)
}
#[tauri::command]
async fn gui_native_stream(
    ipc: Request<'_>,
    host: State<'_, Host>,
    node_id: String,
    path: String,
    stream_id: String,
    channel: Channel<Vec<u8>>,
    identity: Option<IdentityBinding>,
) -> Ipc<()> {
    check_relay_args(&ipc, &["nodeId", "path", "streamId", "channel", "identity"])?;
    let (tx, rx) = oneshot::channel();
    {
        let mut streams = host.streams.lock();
        if stream_id.len() > 128 || streams.len() >= 32 || streams.contains_key(&stream_id) {
            return Err(safe(HostError::InvalidInput));
        }
        streams.insert(stream_id.clone(), tx);
    }
    let forward = async {
        let (relay, mut revoked) = host.sessions.lock().await.relay(&node_id).await?;
        let relay = relay.with_identity(identity.unwrap_or_default())?;
        tokio::select! {
            _ = revoked.changed() => Err(HostError::Unauthenticated),
            result = relay.stream(&path, |bytes| {
                channel.send(bytes.to_vec()).map_err(|_| HostError::Closed)
            }) => result,
        }
    };
    let result = tokio::select! {
        _ = rx => Ok(()),
        result = forward => result,
    };
    host.streams.lock().remove(&stream_id);
    result.map_err(safe)
}
#[tauri::command]
fn gui_stream_cancel(host: State<'_, Host>, stream_id: String) {
    if let Some(tx) = host.streams.lock().remove(&stream_id) {
        let _ = tx.send(());
    }
}
#[tauri::command]
fn gui_share_drain(host: State<'_, Host>) -> Vec<SharedCaptureItem> {
    host.captures.lock().drain()
}
#[tauri::command]
fn gui_share_ack(host: State<'_, Host>, id: String) {
    host.captures.lock().ack(&id)
}
#[tauri::command]
async fn gui_vault_revoke(host: State<'_, Host>, node_id: String) -> Ipc<()> {
    host.sessions.lock().await.revoke(&node_id).map_err(safe)
}
#[tauri::command]
async fn gui_tofu_approve_rotation(
    host: State<'_, Host>,
    node_id: String,
    old_fingerprint: String,
) -> Ipc<()> {
    host.sessions
        .lock()
        .await
        .forget(&node_id, &old_fingerprint)
        .map_err(safe)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|_, _, _| {}));
    builder
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            app.manage(Host {
                sessions: AsyncMutex::new(Sessions::open(app.path().app_local_data_dir()?)?),
                captures: Mutex::default(),
                streams: Mutex::default(),
            });
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    handle.state::<Host>().captures.lock().capture(url)
                }
            });
            if let Some(urls) = app.deep_link().get_current()? {
                for url in urls {
                    app.state::<Host>().captures.lock().capture(url)
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            gui_ping_node,
            gui_pair_uri_parse,
            gui_exchange_and_vault_token,
            gui_native_request,
            gui_native_fetch_asset,
            gui_native_stream,
            gui_stream_cancel,
            gui_share_drain,
            gui_share_ack,
            gui_vault_revoke,
            gui_tofu_approve_rotation
        ])
        .run(tauri::generate_context!())
        .expect("native host startup failed");
}
