use crate::{safe, Ipc};
use pakka_gui_host_core::error::HostError;
use std::{future::Future, path::PathBuf};
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tokio::sync::oneshot;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(
    all(windows, debug_assertions, feature = "dev-driver"),
    derive(serde::Deserialize, serde::Serialize),
    serde(rename_all = "snake_case")
)]
pub(crate) enum PromptKind {
    Confirm,
    Directory,
    ReleaseFile,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(
    all(windows, debug_assertions, feature = "dev-driver"),
    derive(serde::Deserialize, serde::Serialize),
    serde(deny_unknown_fields)
)]
pub(crate) struct Prompt {
    pub kind: PromptKind,
    pub title: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
#[cfg_attr(
    all(windows, debug_assertions, feature = "dev-driver"),
    derive(serde::Deserialize),
    serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)
)]
pub(crate) enum Reply {
    Approve,
    Decline,
    Pick { path: PathBuf },
    Cancel,
}

pub(crate) trait OsInteractionPort {
    fn interact(&self, prompt: Prompt) -> impl Future<Output = Ipc<Reply>> + Send;
}

struct TauriDialogs<'a>(&'a AppHandle);

impl OsInteractionPort for TauriDialogs<'_> {
    async fn interact(&self, prompt: Prompt) -> Ipc<Reply> {
        if prompt.kind == PromptKind::Confirm {
            let (tx, rx) = oneshot::channel();
            self.0
                .dialog()
                .message(prompt.message.unwrap_or_default())
                .title(prompt.title.unwrap_or_default())
                .buttons(MessageDialogButtons::YesNo)
                .show(move |approved| {
                    let _ = tx.send(approved);
                });
            return Ok(if rx.await == Ok(true) {
                Reply::Approve
            } else {
                Reply::Decline
            });
        }
        let (tx, rx) = oneshot::channel();
        let mut dialog = self.0.dialog().file();
        if let Some(title) = prompt.title {
            dialog = dialog.set_title(title);
        }
        let receive = move |path| {
            let _ = tx.send(path);
        };
        match prompt.kind {
            PromptKind::Directory => dialog.pick_folder(receive),
            PromptKind::ReleaseFile => dialog.add_filter("固定发行", &["json"]).pick_file(receive),
            PromptKind::Confirm => unreachable!(),
        }
        let choice = rx.await.map_err(|_| safe(HostError::Closed))?;
        match choice {
            Some(path) => Ok(Reply::Pick {
                path: path
                    .into_path()
                    .map_err(|_| safe(HostError::InvalidInput))?,
            }),
            None => Ok(Reply::Cancel),
        }
    }
}

async fn interact(app: &AppHandle, prompt: Prompt) -> Ipc<Reply> {
    #[cfg(all(windows, debug_assertions, feature = "dev-driver"))]
    {
        use tauri::Manager;
        if let Some(port) = app.try_state::<crate::dev_driver::DialogBroker>() {
            return port.interact(prompt).await;
        }
    }
    TauriDialogs(app).interact(prompt).await
}

pub(crate) async fn confirm(app: &AppHandle, title: &str, message: String) -> bool {
    let reply = interact(
        app,
        Prompt {
            kind: PromptKind::Confirm,
            title: Some(title.to_owned()),
            message: Some(message),
        },
    )
    .await;
    matches!(reply, Ok(Reply::Approve))
}

#[cfg(desktop)]
pub(crate) async fn pick(
    app: &AppHandle,
    kind: PromptKind,
    title: Option<String>,
) -> Ipc<Option<PathBuf>> {
    match interact(
        app,
        Prompt {
            kind,
            title,
            message: None,
        },
    )
    .await?
    {
        Reply::Pick { path } => Ok(Some(path)),
        Reply::Cancel => Ok(None),
        _ => Err(safe(HostError::InvalidInput)),
    }
}
