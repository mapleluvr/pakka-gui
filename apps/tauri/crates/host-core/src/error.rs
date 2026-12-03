use thiserror::Error;
#[derive(Debug, Error, Clone, Copy, PartialEq, Eq)]
pub enum HostError {
    #[error("LOCAL_HOST_UNSUPPORTED")]
    Unsupported,
    #[error("LOCAL_NODE_NOT_FOUND")]
    NodeNotFound,
    #[error("LOCAL_CLI_NOT_FOUND")]
    CliNotFound,
    #[error("LOCAL_RELEASE_INVALID")]
    ReleaseInvalid,
    #[error("LOCAL_NEEDS_INITIAL_CWD")]
    NeedsInitialCwd,
    #[error("LOCAL_MAINTENANCE_BLOCKED")]
    MaintenanceBlocked,
    #[error("LOCAL_SPAWN_FAILED")]
    LocalSpawnFailed,
    #[error("LOCAL_STOP_UNSUPPORTED")]
    LocalStopUnsupported,
    #[error("LOCAL_ACTION_DECLINED")]
    ActionDeclined,
    #[error("LOCAL_STATE_CHANGED")]
    LocalStateChanged,
    #[error("INVALID_INPUT")]
    InvalidInput,
    #[error("INVALID_PING")]
    InvalidPing,
    #[error("FINGERPRINT_MISMATCH")]
    FingerprintMismatch,
    #[error("ENDPOINT_NOT_APPROVED")]
    EndpointNotApproved,
    #[error("UNAUTHENTICATED")]
    Unauthenticated,
    #[error("VAULT_UNAVAILABLE")]
    Vault,
    #[error("PAYLOAD_TOO_LARGE")]
    TooLarge,
    #[error("TRANSPORT_OUTCOME_UNKNOWN")]
    Transport,
    #[error("HTTP_{0}")]
    Http(u16),
    #[error("STREAM_CLOSED")]
    Closed,
}
pub type Result<T> = std::result::Result<T, HostError>;
pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
