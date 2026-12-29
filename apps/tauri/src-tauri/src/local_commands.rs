//! IPC DTOs contain only profile metadata and Fleet identities; pairing remains in Rust.
use crate::{
    local::{LocalStartResult, ProfileInput},
    safe, Host, Ipc,
};
use pakka_gui_host_core::{error::HostError, local_host::*};
use tauri::{AppHandle, State};
#[cfg(desktop)]
use {
    crate::{
        local::LocalState,
        os_interaction::{confirm, pick, PromptKind},
    },
    tauri::Manager,
};

#[cfg(desktop)]
async fn confirm_os_action(app: &AppHandle, title: &str, message: String) -> Ipc<()> {
    // WebView extensions share the IPC caller; side-effecting host process/credential actions require OS confirmation.
    if confirm(app, title, message).await {
        Ok(())
    } else {
        Err(safe(HostError::ActionDeclined))
    }
}

#[tauri::command]
pub async fn gui_local_upgrade_preview(
    app: AppHandle,
    id: String,
) -> Ipc<Option<crate::local::UpgradeOffer>> {
    #[cfg(desktop)]
    {
        let Some(path) = pick(
            &app,
            PromptKind::ReleaseFile,
            Some("选择可信固定发行 release.json".into()),
        )
        .await?
        else {
            return Ok(None);
        };
        let local = app.state::<LocalState>();
        // Preview invokes the configured local CLI; require native approval before execution.
        confirm_os_action(&app, "预览本机 Pakka 更新", format!("允许安装候选并运行其 CLI，核对原 Session 和子 Session 的权限？\n\n{}\n\n仅选择可信发行。预检不会停止实例、批准新权限或切换版本。", path.display())).await?;
        local
            .preview_upgrade(&id, &path)
            .await
            .map(Some)
            .map_err(safe)
    }
    #[cfg(mobile)]
    {
        let _ = (app, id);
        Err(safe(HostError::Unsupported))
    }
}
#[tauri::command]
pub async fn gui_local_upgrade_status(
    app: AppHandle,
    id: String,
    release_id: String,
    session_id: String,
) -> Ipc<UpgradeStatus> {
    #[cfg(desktop)]
    {
        let local = app.state::<LocalState>();
        let profile = local.registry.lock().profile(&id).map_err(safe)?;
        let config = local.registry.lock().config();
        upgrade_status(&profile, &config, &release_id, &session_id)
            .await
            .map_err(safe)
    }
    #[cfg(mobile)]
    {
        let _ = (app, id, release_id, session_id);
        Err(safe(HostError::Unsupported))
    }
}

#[tauri::command]
pub async fn gui_local_upgrade_apply(app: AppHandle, token: String) -> Ipc<UpgradePreview> {
    #[cfg(desktop)]
    {
        let local = app.state::<LocalState>();
        let prompt = local.upgrade_prompt(&token).map_err(safe)?;
        confirm_os_action(&app, "确认固定发行更新", prompt).await?;
        local.apply_upgrade(&token).await.map_err(safe)
    }
    #[cfg(mobile)]
    {
        let _ = (app, token);
        Err(safe(HostError::Unsupported))
    }
}

#[tauri::command]
pub async fn gui_local_env_inspect(app: AppHandle) -> Ipc<LocalHostEnvStatus> {
    #[cfg(desktop)]
    {
        let config = app.state::<LocalState>().registry.lock().config();
        Ok(inspect_env(config).await)
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Ok(LocalHostEnvStatus {
            supported: false,
            config: Default::default(),
            resolved_node_path: None,
            node_version: None,
            resolved_global_cli_path: None,
            diagnostic: Some(HostError::Unsupported.to_string()),
        })
    }
}
#[tauri::command]
pub async fn gui_local_env_configure(
    app: AppHandle,
    config: LocalHostEnvConfig,
) -> Ipc<LocalHostEnvStatus> {
    #[cfg(desktop)]
    {
        confirm_os_action(
            &app,
            "确认本机运行环境路径",
            format!(
                "允许更新本机 Pakka 启动路径配置并探测 Node.js 版本？\n\nNode.js：{}\nCLI 入口：{}",
                config.node_path.as_deref().unwrap_or("（自动探测 PATH）"),
                config.cli_entry_path.as_deref().unwrap_or("（自动探测）")
            ),
        )
        .await?;
        app.state::<LocalState>()
            .registry
            .lock()
            .configure(config.clone())
            .map_err(safe)?;
        Ok(inspect_env(config).await)
    }
    #[cfg(mobile)]
    {
        let _ = (app, config);
        Err(safe(HostError::Unsupported))
    }
}
#[tauri::command]
pub async fn gui_local_profiles_list(app: AppHandle) -> Ipc<Vec<LocalProfileSnapshot>> {
    #[cfg(desktop)]
    {
        let local = app.state::<LocalState>();
        let profiles = local.registry.lock().profiles();
        let tasks: Vec<_> = profiles
            .into_iter()
            .map(|p| {
                let supervisor = local.supervisor.clone();
                tauri::async_runtime::spawn(async move { supervisor.probe(&p).await })
            })
            .collect();
        let mut out = Vec::with_capacity(tasks.len());
        for task in tasks {
            let snap = task
                .await
                .map_err(|_| safe(HostError::Closed))?
                .map_err(safe)?;
            out.push(snap);
        }
        Ok(out)
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Ok(vec![])
    }
}
#[tauri::command]
pub async fn gui_local_profile_save(
    app: AppHandle,
    input: ProfileInput,
) -> Ipc<LocalProfileSnapshot> {
    #[cfg(desktop)]
    {
        let local = app.state::<LocalState>();
        let trimmed_home = input.pakka_home.trim();
        #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
        crate::dev_driver::validate_profile_home(&app, std::path::Path::new(trimmed_home))?;
        let same_existing = input
            .id
            .as_deref()
            .and_then(|id| local.registry.lock().profile(id).ok())
            .is_some_and(|existing| {
                if cfg!(windows) {
                    existing.pakka_home.eq_ignore_ascii_case(trimmed_home)
                } else {
                    existing.pakka_home == trimmed_home
                }
            });
        if !same_existing && !local.is_picked_dir(trimmed_home) {
            confirm_os_action(
                &app,
                "登记本机 Pakka 目录",
                format!(
                    "允许在 Pakka GUI 中登记并管理以下本机数据目录？\n\n名称：{}\n目录：{trimmed_home}",
                    input.name.trim()
                ),
            )
            .await?;
        }
        local.save(input).await.map_err(safe)
    }
    #[cfg(mobile)]
    {
        let _ = (app, input);
        Err(safe(HostError::Unsupported))
    }
}
#[tauri::command]
pub async fn gui_local_profile_remove(app: AppHandle, id: String) -> Ipc<()> {
    #[cfg(desktop)]
    {
        app.state::<LocalState>().remove(&id).await.map_err(safe)
    }
    #[cfg(mobile)]
    {
        let _ = (app, id);
        Err(safe(HostError::Unsupported))
    }
}
#[tauri::command]
pub async fn gui_local_start_and_pair(
    app: AppHandle,
    host: State<'_, Host>,
    id: String,
    initial_cwd: Option<String>,
) -> Ipc<LocalStartResult> {
    #[cfg(desktop)]
    {
        let local = app.state::<LocalState>();
        let mut plan = local
            .plan_start(&host.sessions, &id, initial_cwd.as_deref())
            .await
            .map_err(safe)?;
        if matches!(plan, crate::local::StartPlan::AuthorizedAttach { .. }) {
            match local.execute_start(&host.sessions, &id, &plan).await {
                Ok(res) => return Ok(res),
                Err(HostError::LocalStateChanged) => {
                    plan = local
                        .plan_start(&host.sessions, &id, initial_cwd.as_deref())
                        .await
                        .map_err(safe)?;
                }
                Err(e) => return Err(safe(e)),
            }
        }
        if let Some((title, prompt)) = plan.prompt() {
            confirm_os_action(&app, title, prompt.to_owned()).await?;
        }
        let result = local.execute_start(&host.sessions, &id, &plan).await;
        if let (
            Err(HostError::StartUnconfirmed),
            crate::local::StartPlan::ConfirmSpawn {
                writer_target: Some(target),
                ..
            },
        ) = (&result, &plan)
        {
            let writer = local.preview_writer(&id, target).await.map_err(safe)?;
            if !confirm(&app, "核对原会话并恢复启动", writer.prompt()).await {
                return Err(safe(HostError::WriterExited(writer.pid)));
            }
            local.release_writer(&id, &writer).await.map_err(safe)?;
            // One explicitly approved launch after a confirmed release. No recursive recovery.
            return local
                .execute_start(&host.sessions, &id, &plan)
                .await
                .map_err(safe);
        }
        result.map_err(safe)
    }
    #[cfg(mobile)]
    {
        let _ = (app, host, id, initial_cwd);
        Err(safe(HostError::Unsupported))
    }
}
#[tauri::command]
pub async fn gui_local_stop(app: AppHandle, id: String) -> Ipc<LocalProfileSnapshot> {
    #[cfg(desktop)]
    {
        let local = app.state::<LocalState>();
        let plan = local.plan_stop(&id).await.map_err(safe)?;
        if let Some((title, prompt)) = plan.prompt() {
            confirm_os_action(&app, title, prompt.to_owned()).await?;
        }
        local.execute_stop(&id, &plan).await.map_err(safe)
    }
    #[cfg(mobile)]
    {
        let _ = (app, id);
        Err(safe(HostError::Unsupported))
    }
}
#[tauri::command]
pub fn gui_local_read_logs(app: AppHandle, id: String, max_bytes: Option<usize>) -> Ipc<String> {
    #[cfg(desktop)]
    {
        let p = app
            .state::<LocalState>()
            .registry
            .lock()
            .profile(&id)
            .map_err(safe)?;
        read_logs(&p, max_bytes.unwrap_or(65536)).map_err(safe)
    }
    #[cfg(mobile)]
    {
        let _ = (app, id, max_bytes);
        Err(safe(HostError::Unsupported))
    }
}
#[tauri::command]
pub async fn gui_local_pick_directory(
    app: AppHandle,
    title: Option<String>,
) -> Ipc<Option<String>> {
    #[cfg(desktop)]
    {
        if title
            .as_ref()
            .is_some_and(|title| title.len() > 256 || title.chars().any(char::is_control))
        {
            return Err(safe(HostError::InvalidInput));
        }
        let Some(path) = pick(&app, PromptKind::Directory, title).await? else {
            return Ok(None);
        };
        validate_path(&path).map_err(safe)?;
        let resolved = path.to_string_lossy().into_owned();
        app.state::<LocalState>().record_picked_dir(&resolved);
        Ok(Some(resolved))
    }
    #[cfg(mobile)]
    {
        let _ = (app, title);
        Ok(None)
    }
}
