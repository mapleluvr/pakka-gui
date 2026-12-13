//! Isolated debug host. This module has no WebView IPC entry point.
use crate::os_interaction::{OsInteractionPort, Prompt, PromptKind, Reply};
use crate::{Host, Ipc};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::{self, BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{App, AppHandle, Manager};
use tokio::sync::oneshot;
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, RECT},
    System::{JobObjects::*, Threading::GetCurrentProcess},
    UI::WindowsAndMessaging::{
        GetForegroundWindow, GetSystemMetrics, GetWindowRect, SetWindowPos, HWND_BOTTOM,
        SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SWP_NOACTIVATE, SWP_SHOWWINDOW,
    },
};

const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_LINE: u64 = 32 * 1024;
const ROOT_VAR: &str = "PAKKA_GUI_DEV_DRIVER";
const TOKEN_VAR: &str = "PAKKA_GUI_DEV_TOKEN";
const BROWSER_ARGS: &str = "--remote-debugging-port=0 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

#[derive(Clone, Default)]
pub(crate) struct DialogBroker(Arc<Mutex<Dialogs>>);

#[derive(Default)]
struct Dialogs {
    seq: u64,
    expected: Option<(Prompt, Instant)>,
    pending: Option<(Dialog, oneshot::Sender<Reply>)>,
    last: Option<Dialog>,
}

#[derive(Clone, Serialize)]
struct Dialog {
    seq: u64,
    #[serde(flatten)]
    prompt: Prompt,
    state: &'static str,
}

impl DialogBroker {
    // An external browser would inherit the temporary profile and run first-use setup.
    // An approval acknowledges a simulated handoff only; never record the login URL.
    pub(crate) async fn provider_link(&self, url: &tauri::Url) -> bool {
        matches!(
            self.interact(Prompt {
                kind: PromptKind::Confirm,
                title: Some("provider-link".into()),
                message: Some(url.origin().ascii_serialization()),
            })
            .await,
            Ok(Reply::Approve)
        )
    }

    fn expire(dialogs: &mut Dialogs) {
        if dialogs
            .expected
            .as_ref()
            .is_some_and(|(_, deadline)| *deadline <= Instant::now())
        {
            dialogs.expected = None;
        }
        if dialogs
            .pending
            .as_ref()
            .is_some_and(|(_, response)| response.is_closed())
        {
            if let Some((mut dialog, _)) = dialogs.pending.take() {
                dialog.state = "expired";
                dialogs.last = Some(dialog);
            }
        }
    }

    fn expect(&self, prompt: Prompt) -> io::Result<()> {
        let mut dialogs = self.0.lock();
        Self::expire(&mut dialogs);
        if dialogs.expected.is_some() || dialogs.pending.is_some() {
            return Err(invalid("a dialog is already expected or pending"));
        }
        dialogs.last = None;
        dialogs.expected = Some((prompt, Instant::now() + TIMEOUT));
        Ok(())
    }

    fn observed(&self) -> Option<Dialog> {
        let mut dialogs = self.0.lock();
        Self::expire(&mut dialogs);
        dialogs
            .pending
            .as_ref()
            .map(|(dialog, _)| dialog.clone())
            .or_else(|| dialogs.last.clone())
    }

    fn reply(&self, seq: u64, reply: Reply) -> io::Result<()> {
        let mut dialogs = self.0.lock();
        Self::expire(&mut dialogs);
        let (current, _) = dialogs
            .pending
            .as_ref()
            .ok_or_else(|| invalid("no dialog is pending"))?;
        let valid_kind = match current.prompt.kind {
            PromptKind::Confirm => matches!(reply, Reply::Approve | Reply::Decline),
            PromptKind::Directory | PromptKind::ReleaseFile => {
                matches!(reply, Reply::Pick { .. } | Reply::Cancel)
            }
        };
        if seq != current.seq || !valid_kind {
            return Err(invalid("response does not match the pending dialog"));
        }
        let (mut dialog, sender) = dialogs.pending.take().expect("same dialog under lock");
        let sent = sender.send(reply);
        dialog.state = if sent.is_ok() { "answered" } else { "expired" };
        dialogs.last = Some(dialog);
        sent.map_err(|_| invalid("dialog expired before reply"))
    }

    fn begin(&self, prompt: Prompt) -> Option<oneshot::Receiver<Reply>> {
        let mut dialogs = self.0.lock();
        Self::expire(&mut dialogs);
        dialogs.seq += 1;
        let mut dialog = Dialog {
            seq: dialogs.seq,
            prompt,
            state: "refused",
        };
        if dialogs.pending.is_some()
            || !dialogs
                .expected
                .take()
                .is_some_and(|(expected, _)| dialog.prompt == expected)
        {
            dialogs.last = Some(dialog);
            return None;
        }
        let (tx, rx) = oneshot::channel();
        dialog.state = "pending";
        dialogs.pending = Some((dialog, tx));
        Some(rx)
    }
}

impl OsInteractionPort for DialogBroker {
    async fn interact(&self, prompt: Prompt) -> Ipc<Reply> {
        let refused = match prompt.kind {
            PromptKind::Confirm => Reply::Decline,
            PromptKind::Directory | PromptKind::ReleaseFile => Reply::Cancel,
        };
        let Some(receive) = self.begin(prompt) else {
            return Ok(refused);
        };
        match tokio::time::timeout(TIMEOUT, receive).await {
            Ok(Ok(reply)) => Ok(reply),
            _ => Ok(refused),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    token: String,
    command: Command,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    Health,
    RuntimeStatus,
    Expect { prompt: Prompt },
    Pending,
    Reply { seq: u64, reply: Reply },
    Deeplink { uri: String },
    Resize { width: i32, height: i32 },
    Close,
}

struct IsolationRoot(PathBuf);

pub(crate) fn validate_profile_home(app: &AppHandle, path: &Path) -> Ipc<()> {
    if let Some(scope) = app.try_state::<IsolationRoot>() {
        let child = path
            .strip_prefix(&scope.0)
            .ok()
            .is_some_and(|rest| !rest.as_os_str().is_empty());
        if !child || pakka_gui_host_core::local_host::validate_path(path).is_err() {
            return Err(crate::safe(
                pakka_gui_host_core::error::HostError::InvalidInput,
            ));
        }
    }
    Ok(())
}

pub(crate) struct Launch {
    root: PathBuf,
    token: String,
}

impl Launch {
    pub(crate) fn from_environment() -> io::Result<Option<Self>> {
        let Some(root) = std::env::var_os(ROOT_VAR) else {
            return Ok(None);
        };
        let token = std::env::var(TOKEN_VAR).map_err(|_| invalid("missing driver launch token"))?;
        if token.len() != 64 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(invalid("invalid driver launch token"));
        }
        let root = PathBuf::from(root);
        let marker = root.join(".pakka-gui-dev-session");
        if pakka_gui_host_core::local_host::validate_path(&marker).is_err() || !marker.is_file() {
            return Err(invalid("isolated driver directory is required"));
        }
        for name in ["gui", "webview", "runtime"] {
            let path = root.join(name);
            pakka_gui_host_core::local_host::validate_path(&path)
                .map_err(|_| invalid("invalid isolated driver storage"))?;
            fs::create_dir_all(&path)?;
        }
        if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").map(PathBuf::from)
            != Some(root.join("webview"))
            || std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").as_deref() != Ok(BROWSER_ARGS)
        {
            return Err(invalid("isolated WebView2 options are required at launch"));
        }
        std::env::remove_var(TOKEN_VAR);
        Ok(Some(Self { root, token }))
    }

    pub(crate) fn data(&self) -> PathBuf {
        self.root.join("gui")
    }

    pub(crate) fn profile(&self) -> pakka_gui_host_core::local_host::LocalProfile {
        pakka_gui_host_core::local_host::LocalProfile {
            id: "builtin-default".into(),
            name: "隔离本机实例".into(),
            pakka_home: self.root.join("runtime").to_string_lossy().into_owned(),
            builtin: true,
            hidden: false,
        }
    }

    pub(crate) fn start(&self, app: &App) -> Result<(), Box<dyn std::error::Error>> {
        let broker = DialogBroker::default();
        app.manage(broker.clone());
        app.manage(IsolationRoot(self.root.clone()));
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        let manifest = self.root.join("native.json");
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&manifest)?;
        writeln!(file, "{}", json!({"pid": std::process::id(), "port": port}))?;
        let token = self.token.clone();
        let handle = app.handle().clone();
        let owner = handle.clone();
        std::thread::Builder::new()
            .name("pakka-gui-dev-owner".into())
            .spawn(move || {
                // The external lease owner holds our piped stdin. EOF also covers owner crashes.
                let _ = io::stdin().lock().read(&mut [0]);
                owner.exit(0);
            })?;
        std::thread::Builder::new()
            .name("pakka-gui-dev-driver".into())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    let _ = handle_connection(stream, &token, &handle, &broker);
                }
            })?;
        Ok(())
    }
}

fn place(window: &tauri::WebviewWindow, width: i32, height: i32) -> io::Result<()> {
    if !(300..=2800).contains(&width) || !(260..=2000).contains(&height) {
        return Err(invalid("window dimensions are out of range"));
    }
    let hwnd = window
        .hwnd()
        .map_err(|_| invalid("window handle unavailable"))?
        .0;
    // Place beneath the foreground window, or outside the virtual desktop when it cannot cover it.
    let placed = unsafe {
        let foreground = GetForegroundWindow();
        let mut bounds = RECT::default();
        let covered = !foreground.is_null()
            && foreground != hwnd
            && GetWindowRect(foreground, &mut bounds) != 0
            && bounds.right - bounds.left >= width + 16
            && bounds.bottom - bounds.top >= height + 16;
        let (x, y) = if covered {
            (bounds.left + 8, bounds.top + 8)
        } else {
            (
                GetSystemMetrics(SM_XVIRTUALSCREEN) - width - 80,
                GetSystemMetrics(SM_YVIRTUALSCREEN),
            )
        };
        SetWindowPos(
            hwnd,
            HWND_BOTTOM,
            x,
            y,
            width,
            height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    };
    if placed == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn handle_connection(
    mut stream: TcpStream,
    token: &str,
    app: &AppHandle,
    broker: &DialogBroker,
) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let mut line = Vec::new();
    BufReader::new(&stream)
        .take(MAX_LINE)
        .read_until(b'\n', &mut line)?;
    let request = line
        .ends_with(b"\n")
        .then(|| serde_json::from_slice::<Request>(&line).ok())
        .flatten();
    let result = match request {
        Some(request) if request.token == token => dispatch(request.command, app, broker),
        _ => Err(invalid("invalid or unauthorized driver request")),
    };
    let reply = match result {
        Ok(data) => json!({"ok": true, "data": data}),
        Err(error) => json!({"ok": false, "error": error.to_string()}),
    };
    writeln!(stream, "{reply}")
}

fn dispatch(command: Command, app: &AppHandle, broker: &DialogBroker) -> io::Result<Value> {
    match command {
        Command::Health => {
            return Ok(json!({"pid": std::process::id(), "mode": "pakka-gui-dev-driver:v1"}))
        }
        Command::RuntimeStatus => {
            let local = app.state::<crate::local::LocalState>();
            let profile = local
                .registry
                .lock()
                .profile("builtin-default")
                .map_err(|_| invalid("isolated Runtime profile unavailable"))?;
            let status = tauri::async_runtime::block_on(local.supervisor.probe(&profile))
                .map_err(|_| invalid("isolated Runtime status unavailable"))?;
            return Ok(
                json!({"state": status.state, "pid": status.pid, "sessionId": status.session_id}),
            );
        }
        Command::Expect { prompt } => broker.expect(prompt)?,
        Command::Pending => return Ok(json!(broker.observed())),
        Command::Reply { seq, reply } => broker.reply(seq, reply)?,
        Command::Deeplink { uri } => {
            let pair = pakka_gui_host_core::pairing::Pairing::parse(&uri)
                .map_err(|_| invalid("invalid pairing deep link"))?;
            app.state::<Host>().captures.lock().prepare(pair, true);
        }
        Command::Resize { width, height } => {
            let window = app
                .get_webview_window("main")
                .ok_or_else(|| invalid("missing main WebView"))?;
            place(&window, width, height)?;
        }
        Command::Close => {
            let window = app
                .get_webview_window("main")
                .ok_or_else(|| invalid("missing main WebView"))?;
            window
                .close()
                .map_err(|_| invalid("cannot close main WebView"))?;
        }
    }
    Ok(Value::Null)
}

pub(crate) struct GuiJob(HANDLE);

impl GuiJob {
    pub(crate) fn attach_gui() -> io::Result<()> {
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Self(handle);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        unsafe {
            if SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(handle, GetCurrentProcess()) == 0
            {
                return Err(io::Error::last_os_error());
            }
        }
        // The process keeps the only handle until exit, including abnormal exit.
        std::mem::forget(job);
        Ok(())
    }
}

impl Drop for GuiJob {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prompt(kind: PromptKind, title: &str) -> Prompt {
        Prompt {
            kind,
            title: Some(title.into()),
            message: None,
        }
    }

    #[tokio::test]
    async fn provider_handoff_is_simulated_and_only_reports_the_origin() {
        let broker = DialogBroker::default();
        let url = tauri::Url::parse("https://example.org/private?state=hidden#more").unwrap();
        assert!(!broker.provider_link(&url).await);
        let seen = broker.observed().unwrap();
        assert_eq!(seen.state, "refused");
        assert_eq!(seen.prompt.title.as_deref(), Some("provider-link"));
        assert_eq!(seen.prompt.message.as_deref(), Some("https://example.org"));
        broker.expect(seen.prompt).unwrap();
        let (accepted, ()) = tokio::join!(broker.provider_link(&url), async {
            let seen = broker.observed().unwrap();
            assert_eq!(seen.state, "pending");
            broker.reply(seen.seq, Reply::Approve).unwrap();
        });
        assert!(accepted);
        assert!(!broker.provider_link(&url).await);
    }

    #[tokio::test]
    async fn unexpected_or_different_confirmation_is_refused() {
        let broker = DialogBroker::default();
        let expected = prompt(PromptKind::Confirm, "Expected title");
        broker.expect(expected.clone()).unwrap();
        assert_eq!(
            broker
                .interact(prompt(PromptKind::Confirm, "Different title"))
                .await
                .unwrap(),
            Reply::Decline
        );
        let seen = broker.observed().unwrap();
        assert_eq!(seen.state, "refused");
        assert!(broker.reply(seen.seq, Reply::Approve).is_err());
        assert_eq!(broker.interact(expected).await.unwrap(), Reply::Decline);
    }

    #[tokio::test]
    async fn a_reply_is_bound_to_the_live_prompt_and_kind() {
        let broker = DialogBroker::default();
        for reply in [Reply::Approve, Reply::Decline] {
            let expected = prompt(PromptKind::Confirm, "Expected title");
            broker.expect(expected.clone()).unwrap();
            let receive = broker.begin(expected).unwrap();
            let seen = broker.observed().unwrap();
            assert_eq!(seen.state, "pending");
            assert!(broker.reply(seen.seq + 1, Reply::Approve).is_err());
            assert!(broker.reply(seen.seq, Reply::Cancel).is_err());
            assert!(broker
                .expect(prompt(PromptKind::Confirm, "Another prompt"))
                .is_err());
            let approve = reply == Reply::Approve;
            broker.reply(seen.seq, reply).unwrap();
            assert_eq!(receive.await.unwrap() == Reply::Approve, approve);
            assert!(broker.reply(seen.seq, Reply::Approve).is_err());
        }
    }

    #[tokio::test]
    async fn picker_accepts_only_an_explicit_path_or_cancel() {
        let broker = DialogBroker::default();
        let expected = prompt(PromptKind::Directory, "Pick test directory");
        assert_eq!(
            broker.interact(expected.clone()).await.unwrap(),
            Reply::Cancel
        );
        broker.expect(expected.clone()).unwrap();
        let receive = broker.begin(expected).unwrap();
        let seen = broker.observed().unwrap();
        assert!(broker.reply(seen.seq, Reply::Approve).is_err());
        let path = PathBuf::from("C:/isolated/smoke");
        broker
            .reply(seen.seq, Reply::Pick { path: path.clone() })
            .unwrap();
        assert_eq!(receive.await.unwrap(), Reply::Pick { path });
    }
}
