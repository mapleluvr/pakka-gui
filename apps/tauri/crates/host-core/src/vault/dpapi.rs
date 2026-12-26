use crate::error::{HostError, Result};
use std::{
    ptr::{null, null_mut},
    slice,
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};
use zeroize::{Zeroize, Zeroizing};

fn input(bytes: &[u8]) -> Result<CRYPT_INTEGER_BLOB> {
    Ok(CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into().map_err(|_| HostError::TooLarge)?,
        pbData: bytes.as_ptr().cast_mut(),
    })
}

// The current Windows user owns the DPAPI protection scope. Both calls allocate
// the output with LocalAlloc. Erase it before returning ownership to Windows.
struct Output(CRYPT_INTEGER_BLOB);
impl Output {
    fn copy(&self) -> Result<Vec<u8>> {
        if self.0.pbData.is_null() || self.0.cbData == 0 {
            return Err(HostError::Vault);
        }
        Ok(unsafe { slice::from_raw_parts(self.0.pbData, self.0.cbData as usize) }.to_vec())
    }
}
impl Drop for Output {
    fn drop(&mut self) {
        if !self.0.pbData.is_null() {
            unsafe {
                slice::from_raw_parts_mut(self.0.pbData, self.0.cbData as usize).zeroize();
                LocalFree(self.0.pbData.cast());
            }
        }
    }
}

pub(super) fn protect(plaintext: &[u8]) -> Result<Vec<u8>> {
    let data = input(plaintext)?;
    let mut out = Output(CRYPT_INTEGER_BLOB::default());
    let ok = unsafe {
        CryptProtectData(
            &data,
            null(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out.0,
        )
    };
    if ok == 0 {
        return Err(HostError::Vault);
    }
    out.copy()
}

pub(super) fn unprotect(ciphertext: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let data = input(ciphertext)?;
    let mut out = Output(CRYPT_INTEGER_BLOB::default());
    let ok = unsafe {
        CryptUnprotectData(
            &data,
            null_mut(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out.0,
        )
    };
    if ok == 0 {
        return Err(HostError::Vault);
    }
    out.copy().map(Zeroizing::new)
}
