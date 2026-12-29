//! A read-only check of the exact CLI and Session approved for a failed
//! launch. A separate native confirmation is required to apply a preview.
use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WriterTarget {
    home: PathBuf,
    node: PathBuf,
    entry: PathBuf,
    entry_digest: [u8; 32],
    release_id: Option<String>,
    session: String,
    storage: PathBuf,
    state_digest: [u8; 32],
}

#[derive(PartialEq, Eq)]
pub struct WriterPlan {
    pub target: WriterTarget,
    pub pid: u32,
    digest: String,
    related: Vec<String>,
    incomplete: bool,
}

fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

impl WriterTarget {
    pub async fn capture(
        p: &LocalProfile,
        config: &LocalHostEnvConfig,
        session: &str,
    ) -> Result<Self> {
        if !uuid(session) {
            return Err(HostError::StorageUnverified);
        }
        let home = PathBuf::from(&p.pakka_home);
        let mut roots: Vec<_> = data_roots(&home)?
            .into_iter()
            .filter(|d| exists(&d.join("launcher-state.json")))
            .collect();
        roots.sort();
        roots.dedup();
        let [root] = roots.as_slice() else {
            return Err(HostError::StorageUnverified);
        };
        let state = root.join("launcher-state.json");
        let raw = bytes(&state, 131072)?;
        let v: Value = serde_json::from_slice(&raw).map_err(|_| HostError::StorageUnverified)?;
        let storage = root.join("sessions").join(session);
        if v["phase"] != "ready"
            || v["version"] != 1
            || v["sessionId"] != session
            || v["sessionFile"].as_str().map(Path::new).as_deref()
                != Some(storage.join("main.sqlite").as_path())
        {
            return Err(HostError::StorageUnverified);
        }
        let file = storage.join("main.sqlite");
        validate_path(&file)?;
        if !file.is_file() {
            return Err(HostError::StorageMissing);
        }
        let (node, _) = resolve_node(config).await?;
        // Never switch to another maintenance CLI behind the user's back.
        let selected = resolve_entry(&home, config, Some(&node))?;
        let entry = selected.path;
        Ok(Self {
            home,
            node,
            entry_digest: digest(&entry)?,
            entry,
            release_id: selected.release_id,
            session: session.into(),
            storage,
            state_digest: Sha256::digest(raw).into(),
        })
    }

    pub fn session(&self) -> &str {
        &self.session
    }

    pub async fn check(&self, p: &LocalProfile, config: &LocalHostEnvConfig) -> Result<()> {
        if Self::capture(p, config, &self.session).await.as_ref() != Ok(self) {
            return Err(HostError::LocalStateChanged);
        }
        Ok(())
    }

    pub async fn preview(&self) -> Result<WriterPlan> {
        let value = tokio::time::timeout(
            Duration::from_secs(8),
            cli_selected(
                &self.home,
                &self.node,
                &self.entry,
                &["recover", "writer"],
                self.release_id.as_deref(),
            ),
        )
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or(HostError::StartUnconfirmed)?;
        if value["operation"] != "writer"
            || value["sessionId"] != self.session
            || value["storageDir"].as_str().map(Path::new) != Some(self.storage.as_path())
            || !value["nonce"].as_str().is_some_and(uuid)
            || digest(&self.entry)? != self.entry_digest
        {
            return Err(HostError::StorageUnverified);
        }
        let pid = value["pid"]
            .as_u64()
            .filter(|p| (1..=i32::MAX as u64).contains(p))
            .ok_or(HostError::WriterUnknown)? as u32;
        match value.get("writerState") {
            None if value.get("confirmDigest").is_none() => return Err(legacy_writer(pid)),
            Some(state) if state == "active" => return Err(HostError::WriterActive(pid)),
            Some(state) if state == "exited" => {}
            _ => return Err(HostError::WriterUnknown),
        }
        let digest = value["confirmDigest"]
            .as_str()
            .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or(HostError::WriterUnknown)?;
        let mut related = vec![];
        if let Some(values) = value.get("relatedSessions") {
            let Some(ids) = values.as_array().filter(|ids| ids.len() <= 8) else {
                return Err(HostError::StorageUnverified);
            };
            for id in ids {
                let id = id
                    .as_str()
                    .filter(|id| uuid(id) && *id != self.session)
                    .ok_or(HostError::StorageUnverified)?;
                related.push(id.to_owned());
            }
        }
        Ok(WriterPlan {
            target: self.clone(),
            pid,
            digest: digest.into(),
            related,
            incomplete: value["relatedIncomplete"] == true,
        })
    }
}

impl WriterPlan {
    pub fn prompt(&self) -> String {
        let mut message = format!("进程 {} 已退出，原会话仍保留写入占用。\n\n数据目录：{}\nSession：{}\n\n允许先备份这条占用记录，再释放它并启动、连接原实例吗？上次中断的任务结果仍需核对。取消将保留原记录。",
            self.pid, self.target.home.display(), self.target.session);
        if !self.related.is_empty() {
            message.push_str("\n\n本次仅处理上方 Session。以下会话也记录了同一进程号，请在相同数据目录用 pakka recover writer --session <ID> 分别核对：\n");
            message.push_str(&self.related.join("\n"));
        }
        if self.incomplete {
            message.push_str("\n其他会话未全部核实。");
        }
        message
    }

    /// Called under the profile lock after native confirmation. The CLI
    /// checks the digest and writer liveness again at the storage boundary.
    pub async fn apply(&self, p: &LocalProfile, config: &LocalHostEnvConfig) -> Result<()> {
        let t = &self.target;
        t.check(p, config).await?;
        if t.preview().await.as_ref() != Ok(self) {
            return Err(HostError::LocalStateChanged);
        }
        t.check(p, config).await?;
        let receipt = cli_selected(
            &t.home,
            &t.node,
            &t.entry,
            &[
                "recover",
                "writer",
                "--confirm",
                &t.session,
                "--expect-claim",
                &self.digest,
            ],
            t.release_id.as_deref(),
        )
        .await
        .map_err(|_| HostError::ReleaseUnconfirmed)?;
        if receipt["status"] != "released"
            || receipt["sessionId"] != t.session
            || receipt["pid"] != self.pid
            || receipt["storageFile"].as_str().map(Path::new)
                != Some(t.storage.join("main.sqlite").as_path())
            || !receipt["preservedClaim"].as_str().is_some_and(|s| {
                Path::new(s).parent() == Some(t.home.join("maintenance").as_path())
            })
        {
            return Err(HostError::ReleaseUnconfirmed);
        }
        Ok(())
    }
}

// Legacy previews lack a bound confirmation. Liveness only changes the
// instructions; neither "exited" nor any log line permits a release.
#[cfg(windows)]
fn legacy_writer(pid: u32) -> HostError {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_INVALID_PARAMETER},
        System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if !process.is_null() {
            CloseHandle(process);
            HostError::WriterActive(pid)
        } else if GetLastError() == ERROR_INVALID_PARAMETER {
            HostError::WriterLegacy(pid)
        } else {
            HostError::WriterUnknown
        }
    }
}
#[cfg(unix)]
fn legacy_writer(pid: u32) -> HostError {
    if unsafe { libc::kill(pid as i32, 0) } == 0 {
        HostError::WriterActive(pid)
    } else if std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
        HostError::WriterLegacy(pid)
    } else {
        HostError::WriterUnknown
    }
}
