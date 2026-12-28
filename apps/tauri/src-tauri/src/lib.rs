#[cfg(all(not(debug_assertions), feature = "dev-driver"))]
compile_error!("dev-driver must never be enabled in release builds");

#[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
mod dev_driver;
mod local;
mod local_commands;
mod management_commands;
use management_commands::*;
mod os_interaction;
mod provider_link;
mod state;
use local_commands::*;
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
    node_id: Option<String>,
) -> Ipc<(GuiNodePingResponse, PinStatus)> {
    Sessions::ping_shared(&host.sessions, &endpoint, node_id.as_deref())
        .await
        .map_err(safe)
}
#[tauri::command]
async fn gui_approve_endpoint(
    app: tauri::AppHandle,
    host: State<'_, Host>,
    node_id: String,
    endpoint: String,
) -> Ipc<()> {
    let endpoint = pakka_gui_host_core::pairing::origin(&endpoint).map_err(safe)?;
    if node_id.len() != 27 || !pakka_gui_host_core::pairing::token_chars(&node_id) {
        return Err(safe(HostError::InvalidInput));
    }
    // WebView extensions share the IPC caller. Keep the recipient confirmation in the OS.
    if !os_interaction::confirm(
        &app,
        "信任新的节点端点",
        format!("允许向以下端点发送节点 {node_id} 的设备凭据？\n\n{endpoint}"),
    )
    .await
    {
        return Err(safe(HostError::InvalidInput));
    }
    host.sessions
        .lock()
        .await
        .approve_endpoint(&node_id, &endpoint)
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
    let (relay, mut binding) = Sessions::relay_shared(&host.sessions, &node_id, identity)
        .await
        .map_err(safe)?;
    let reply = tokio::select! {
        biased;
        _ = binding.changed() => return Err(safe(HostError::Unauthenticated)),
        reply = relay.request(&method, &path, body) => reply.map_err(safe)?,
    };
    if reply.status == 401 && method == "POST" && path == "/pakka-webui/rpc" {
        let mut sessions = host.sessions.lock().await;
        // A new pairing drops the original sender while this request is in flight.
        if binding.has_changed().is_ok() {
            sessions.revoke(&node_id).map_err(safe)?;
        }
    }
    Ok(reply)
}
#[tauri::command]
async fn gui_native_fetch_asset(
    ipc: Request<'_>,
    host: State<'_, Host>,
    node_id: String,
    path: String,
    identity: Option<IdentityBinding>,
) -> Ipc<Reply> {
    check_relay_args(&ipc, &["nodeId", "path", "identity"])?;
    let (relay, mut binding) = Sessions::relay_shared(&host.sessions, &node_id, identity)
        .await
        .map_err(safe)?;
    tokio::select! {
        biased;
        _ = binding.changed() => Err(safe(HostError::Unauthenticated)),
        reply = relay.asset(&path) => reply.map_err(safe),
    }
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
        let (relay, mut revoked) =
            Sessions::relay_shared(&host.sessions, &node_id, identity).await?;
        tokio::select! {
            biased;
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
    let context = tauri::generate_context!();
    #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
    let driver = dev_driver::Launch::from_environment().expect("invalid dev-driver launch");
    #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
    let (context, isolated) = {
        let mut context = context;
        if driver.is_some() {
            dev_driver::GuiJob::attach_gui().expect("could not isolate dev-driver GUI process");
            for window in &mut context.config_mut().app.windows {
                window.visible = false;
                window.focus = false;
            }
        }
        (context, driver.is_some())
    };
    #[cfg(all(desktop, not(all(windows, debug_assertions, feature = "dev-driver"))))]
    let isolated = false;
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = if isolated {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
    };
    // Host-only command: arbitrary WebView links never inherit the opener.
    #[cfg(not(all(windows, debug_assertions, feature = "dev-driver")))]
    let builder = builder.plugin(
        tauri_plugin_opener::Builder::new()
            .open_js_links_on_click(false)
            .build(),
    );
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_deep_link::init())
        .setup(move |app| {
            let installed_data = || app.path().app_local_data_dir();
            #[cfg(not(all(windows, debug_assertions, feature = "dev-driver")))]
            let data_dir = installed_data()?;
            #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
            let data_dir = match &driver {
                Some(driver) => driver.data(),
                None => installed_data()?,
            };
            #[cfg(desktop)]
            {
                #[cfg(not(all(windows, debug_assertions, feature = "dev-driver")))]
                let seeds = pakka_gui_host_core::local_host::discover_profiles();
                #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
                let seeds = driver.as_ref().map_or_else(
                    pakka_gui_host_core::local_host::discover_profiles,
                    |driver| vec![driver.profile()],
                );
                let local = local::LocalState::open(data_dir.clone(), seeds)?;
                #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
                let local = if isolated {
                    local.with_dev_driver_breakaway()
                } else {
                    local
                };
                app.manage(local);
            }
            app.manage(Host {
                sessions: AsyncMutex::new(Sessions::open(data_dir)?),
                captures: Mutex::default(),
                streams: Mutex::default(),
            });
            #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
            if let Some(driver) = &driver {
                driver.start(app)?;
                return Ok(());
            }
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
            gui_approve_endpoint,
            gui_pair_uri_parse,
            gui_exchange_and_vault_token,
            gui_native_request,
            provider_link::gui_open_provider_link,
            gui_native_fetch_asset,
            gui_native_stream,
            gui_stream_cancel,
            gui_share_drain,
            gui_share_ack,
            gui_vault_revoke,
            gui_tofu_approve_rotation,
            gui_local_env_inspect,
            gui_local_env_configure,
            gui_local_profiles_list,
            gui_local_profile_save,
            gui_local_profile_remove,
            gui_local_start_and_pair,
            gui_local_stop,
            gui_local_read_logs,
            gui_local_pick_directory,
            gui_local_upgrade_preview,
            gui_local_upgrade_apply,
            gui_local_upgrade_status,
            gui_management_connect,
            gui_management_binding,
            gui_management_request
        ])
        .run(context)
        .expect("native host startup failed");
}
