use crate::state::Sessions;
use crate::{check_relay_args, safe, Host, Ipc};
use pakka_gui_host_core::{
    error::HostError, management::ManagementBinding, transport::IdentityBinding,
};
use tauri::{ipc::Request, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tokio::sync::oneshot;

async fn approve(app: &tauri::AppHandle, text: String) -> Ipc<()> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .message(text)
        .title("目标主机管理")
        .buttons(MessageDialogButtons::YesNo)
        .show(move |ok| {
            let _ = tx.send(ok);
        });
    if rx.await != Ok(true) {
        return Err(safe(HostError::ActionDeclined));
    }
    Ok(())
}
#[tauri::command]
pub async fn gui_management_connect(
    app: tauri::AppHandle,
    host: State<'_, Host>,
    node_id: String,
    session_id: String,
    identity: IdentityBinding,
) -> Ipc<ManagementBinding> {
    let (relay, watch) = Sessions::relay_shared(&host.sessions, &node_id, Some(identity))
        .await
        .map_err(safe)?;
    let grant = relay.host_management_grant().await.map_err(safe)?;
    if grant.binding.target_id != session_id || watch.has_changed().is_err() {
        return Err(safe(HostError::Unauthenticated));
    }
    approve(&app,format!("接入此主机的启停与更新管理？\n\n节点：{node_id}\n原 Session：{}\n管理地址：{}\n证书 SHA-256：{}\n\n权限随本次登录撤销或过期而失效。",grant.binding.target_id,grant.binding.endpoint,grant.binding.certificate_sha256)).await?;
    let mut sessions = host.sessions.lock().await;
    if watch.has_changed().is_err() {
        return Err(safe(HostError::Unauthenticated));
    }
    let binding = grant.binding.clone();
    sessions.store_management(&node_id, grant).map_err(safe)?;
    Ok(binding)
}
#[tauri::command]
pub async fn gui_management_binding(
    host: State<'_, Host>,
    node_id: String,
) -> Ipc<Option<ManagementBinding>> {
    match host.sessions.lock().await.management_binding(&node_id) {
        Ok(binding) => Ok(Some(binding)),
        Err(HostError::Unauthenticated) => Ok(None),
        Err(e) => Err(safe(e)),
    }
}
#[tauri::command]
pub async fn gui_management_request(
    ipc: Request<'_>,
    app: tauri::AppHandle,
    host: State<'_, Host>,
    node_id: String,
    session_id: String,
    body: serde_json::Value,
) -> Ipc<serde_json::Value> {
    check_relay_args(&ipc, &["nodeId", "sessionId", "body"])?;
    let binding = host
        .sessions
        .lock()
        .await
        .management_binding(&node_id)
        .map_err(safe)?;
    if binding.target_id != session_id {
        return Err(safe(HostError::InvalidInput));
    }
    let op = body
        .get("op")
        .and_then(|v| v.as_str())
        .ok_or_else(|| safe(HostError::InvalidInput))?;
    let text = match op {
        "lookup" | "status" => None,
        "start" => Some("启动并核对原 Session"),
        "stop" => Some("正常停止此实例"),
        "update" => Some("正常停机、冷备份及离线检查后切换批准发行"),
        "revoke" => Some("撤销指定登录及其派生管理权限"),
        _ => return Err(safe(HostError::InvalidInput)),
    };
    if let Some(text) = text {
        approve(
            &app,
            format!(
                "{text}？\n\n主机：{}\nSession：{}\n发行/登录：{}",
                binding.endpoint,
                binding.target_id,
                body.get("releaseId")
                    .or_else(|| body.get("loginId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("—")
            ),
        )
        .await?;
    }
    let sessions = host.sessions.lock().await;
    let current = sessions.management_binding(&node_id).map_err(safe)?;
    if current.login_id != binding.login_id
        || current.target_id != binding.target_id
        || current.certificate_sha256 != binding.certificate_sha256
    {
        return Err(safe(HostError::Unauthenticated));
    }
    sessions
        .management_request(&node_id, body)
        .await
        .map_err(safe)
}
