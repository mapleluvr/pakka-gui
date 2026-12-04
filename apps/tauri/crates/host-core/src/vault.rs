use crate::{
    error::{HostError, Result},
    pairing::token_chars,
};
use chacha20poly1305::{
    aead::{Aead, AeadCore, OsRng},
    KeyInit, XChaCha20Poly1305,
};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fmt,
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::PathBuf,
};
use zeroize::{Zeroize, Zeroizing};

#[derive(Clone)]
pub struct Secret(Zeroizing<String>);
impl Secret {
    pub fn new(s: String) -> Self {
        Self(Zeroizing::new(s))
    }
    pub fn expose(&self) -> &str {
        &self.0
    }
}
impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

pub struct ValidToken {
    pub secret: Secret,
    pub expires_at_ms: u64,
}

pub trait CredentialVault: Send + Sync {
    fn store_token(&self, node_id: &str, token: Secret, expires_at: u64) -> Result<()>;
    fn get_valid_session(&self, node_id: &str, now_ms: u64) -> Result<Option<ValidToken>>;
    fn get_valid_token(&self, node_id: &str, now_ms: u64) -> Result<Option<Secret>> {
        Ok(self
            .get_valid_session(node_id, now_ms)?
            .map(|entry| entry.secret))
    }
    fn revoke_token(&self, node_id: &str) -> Result<()>;
    fn list_authenticated_nodes(&self, now_ms: u64) -> Result<Vec<String>>;
}
#[derive(Serialize, Deserialize)]
struct Entry {
    token: String,
    expires_at: u64,
}
impl Drop for Entry {
    fn drop(&mut self) {
        self.token.zeroize();
    }
}
type Entries = BTreeMap<String, Entry>;
trait Storage {
    fn access<T>(&self, write: bool, f: impl FnOnce(&mut Entries) -> T) -> Result<T>;
}
impl<S: Storage + Send + Sync> CredentialVault for S {
    fn store_token(&self, id: &str, token: Secret, expires_at: u64) -> Result<()> {
        if id.is_empty()
            || id.len() > 128
            || token.expose().len() != 43
            || !token_chars(token.expose())
        {
            return Err(HostError::InvalidInput);
        }
        self.access(true, |entries| {
            entries.insert(
                id.to_owned(),
                Entry {
                    token: token.expose().to_owned(),
                    expires_at,
                },
            );
        })
    }
    fn get_valid_session(&self, id: &str, now: u64) -> Result<Option<ValidToken>> {
        self.access(false, |entries| {
            entries
                .get(id)
                .filter(|e| e.expires_at > now)
                .map(|e| ValidToken {
                    secret: Secret::new(e.token.clone()),
                    expires_at_ms: e.expires_at,
                })
        })
    }
    fn revoke_token(&self, id: &str) -> Result<()> {
        self.access(true, |entries| {
            entries.remove(id);
        })
    }
    fn list_authenticated_nodes(&self, now: u64) -> Result<Vec<String>> {
        self.access(false, |entries| {
            entries
                .iter()
                .filter(|(_, e)| e.expires_at > now)
                .map(|(id, _)| id.clone())
                .collect()
        })
    }
}
#[derive(Default)]
pub struct MemoryVault(Mutex<Entries>);
impl Storage for MemoryVault {
    fn access<T>(&self, _: bool, f: impl FnOnce(&mut Entries) -> T) -> Result<T> {
        Ok(f(&mut self.0.lock()))
    }
}

#[cfg(windows)]
mod dpapi;

/// Atomic, encrypted snapshots in a private application directory.
/// Keyed snapshots retain their original nonce-prefixed file format.
pub struct EncryptedFileVault {
    path: PathBuf,
    protection: Protection,
}

enum Protection {
    Key(Zeroizing<[u8; 32]>),
    #[cfg(windows)]
    WindowsUser,
}

impl Protection {
    fn seal(&self, plaintext: &[u8]) -> Result<Vec<u8>> {
        match self {
            Self::Key(key) => {
                let cipher = XChaCha20Poly1305::new((&**key).into());
                let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
                let mut bytes = nonce.to_vec();
                bytes.extend(
                    cipher
                        .encrypt(&nonce, plaintext)
                        .map_err(|_| HostError::Vault)?,
                );
                Ok(bytes)
            }
            #[cfg(windows)]
            Self::WindowsUser => dpapi::protect(plaintext),
        }
    }

    fn open(&self, data: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        match self {
            Self::Key(key) => {
                let (nonce, ciphertext) = data.split_at_checked(24).ok_or(HostError::Vault)?;
                let cipher = XChaCha20Poly1305::new((&**key).into());
                cipher
                    .decrypt(nonce.into(), ciphertext)
                    .map(Zeroizing::new)
                    .map_err(|_| HostError::Vault)
            }
            #[cfg(windows)]
            Self::WindowsUser => dpapi::unprotect(data),
        }
    }
}
impl fmt::Debug for EncryptedFileVault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("EncryptedFileVault([REDACTED])")
    }
}
impl fmt::Debug for MemoryVault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("MemoryVault([REDACTED])")
    }
}
impl EncryptedFileVault {
    pub fn new(path: PathBuf, key: [u8; 32]) -> Self {
        Self {
            path,
            protection: Protection::Key(Zeroizing::new(key)),
        }
    }

    #[cfg(windows)]
    pub fn for_windows_user(path: PathBuf) -> Self {
        Self {
            path,
            protection: Protection::WindowsUser,
        }
    }
}
impl Storage for EncryptedFileVault {
    fn access<T>(&self, write: bool, f: impl FnOnce(&mut Entries) -> T) -> Result<T> {
        let error = |_| HostError::Vault;
        let mut lock_name = self.path.as_os_str().to_os_string();
        lock_name.push(".lock");
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(lock_name)
            .map_err(error)?;
        fs2::FileExt::lock_exclusive(&lock).map_err(error)?;
        const MAX: u64 = 4 * 1024 * 1024;
        let mut entries: Entries = match File::open(&self.path) {
            Ok(file) => {
                let mut data = Vec::new();
                file.take(MAX + 1).read_to_end(&mut data).map_err(error)?;
                if data.len() < 40 || data.len() as u64 > MAX {
                    return Err(HostError::Vault);
                }
                let plain = self.protection.open(&data)?;
                serde_json::from_slice(&plain).map_err(|_| HostError::Vault)?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Entries::new(),
            Err(_) => return Err(HostError::Vault),
        };
        let result = f(&mut entries);
        if write {
            let plain = Zeroizing::new(serde_json::to_vec(&entries).map_err(|_| HostError::Vault)?);
            let ciphertext = self.protection.seal(&plain)?;
            if ciphertext.len() > MAX as usize {
                return Err(HostError::TooLarge);
            }
            let mut tmp =
                tempfile::NamedTempFile::new_in(self.path.parent().ok_or(HostError::Vault)?)
                    .map_err(error)?;
            tmp.write_all(&ciphertext)
                .and_then(|_| tmp.as_file().sync_all())
                .map_err(error)?;
            tmp.persist(&self.path).map_err(|_| HostError::Vault)?;
        }
        Ok(result)
    }
}
