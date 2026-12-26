//! Only the codes emitted during this launch can affect the explanation.
//! Log text never supplies an identity, a command or permission to recover.
use super::*;
use std::io::Write;

const SEPARATOR: &str = "=== Pakka GUI";
pub(super) struct LaunchLog {
    pub output: File,
    reader: File,
    offset: u64,
    marker: String,
}
impl LaunchLog {
    pub(super) fn begin(path: &Path) -> Result<Self> {
        let mut output = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|_| HostError::AccessDenied)?;
        let mut reader = File::open(path).map_err(|_| HostError::AccessDenied)?;
        let offset = reader
            .seek(SeekFrom::End(0))
            .map_err(|_| HostError::LocalSpawnFailed)?;
        let marker = format!(
            "\n{SEPARATOR} · 本次启动 {}-{} ===\n",
            std::process::id(),
            now_ms()
        );
        output
            .write_all(marker.as_bytes())
            .map_err(|_| HostError::LocalSpawnFailed)?;
        Ok(Self {
            output,
            reader,
            offset,
            marker,
        })
    }

    pub(super) fn classify(&self) -> HostError {
        self.code().unwrap_or(HostError::LocalSpawnFailed)
    }

    fn code(&self) -> Option<HostError> {
        let mut reader = self.reader.try_clone().ok()?;
        reader.seek(SeekFrom::Start(self.offset)).ok()?;
        let mut bytes = vec![];
        reader.take(65537).read_to_end(&mut bytes).ok()?;
        if bytes.len() > 65536 {
            return None;
        }
        let text = std::str::from_utf8(&bytes)
            .ok()?
            .strip_prefix(&self.marker)?;
        if text.contains(SEPARATOR) {
            return None;
        }
        let (code, _) = text
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())?
            .split_once(": ")?;
        Some(match code {
            "PAKKA_PORT_IN_USE" => HostError::PortInUse,
            "PAKKA_PORT_UNSAFE" => HostError::PortUnsafe,
            "PAKKA_ACCESS_DENIED" => HostError::AccessDenied,
            "PAKKA_DISK_FULL" => HostError::DiskFull,
            "PAKKA_STORAGE_MISSING" => HostError::StorageMissing,
            "PAKKA_STORAGE_UNVERIFIED"
            | "PAKKA_STATE_INVALID"
            | "PAKKA_STATE_MISSING"
            | "PAKKA_STATE_CONFLICT"
            | "PAKKA_RECOVERY_IDENTITY_REQUIRED" => HostError::StorageUnverified,
            "PAKKA_CONFIG_INVALID" | "PAKKA_CONFIG_REFERENCE_INVALID" => HostError::ConfigInvalid,
            "PAKKA_CONFIG_MISSING" => HostError::ConfigMissing,
            "PAKKA_WORKSPACE_MISMATCH" => HostError::WorkspaceMismatch,
            "PAKKA_PROFILE_MISMATCH" => HostError::ProfileMismatch,
            "PAKKA_RELEASE_SELECTION" => HostError::ReleaseInvalid,
            "PAKKA_MAINTENANCE_REQUIRED" => HostError::MaintenanceBlocked,
            "PAKKA_PUBLICATION_UNCONFIRMED" | "PAKKA_OWNER_FILE_EXISTS" => {
                HostError::PublicationUnconfirmed
            }
            "PAKKA_WRITER_UNKNOWN" => HostError::WriterUnknown,
            "PAKKA_START_RACE" => HostError::LocalStateChanged,
            "PAKKA_STARTUP_UNCONFIRMED" | "PAKKA_WRITER_ACTIVE" | "PAKKA_WRITER_EXITED" => {
                HostError::StartUnconfirmed
            }
            _ => return None,
        })
    }
}
