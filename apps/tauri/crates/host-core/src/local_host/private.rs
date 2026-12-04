use super::*;
#[cfg(windows)]
pub(super) fn verify_owner(file: &File) -> Result<()> {
    use std::{
        os::windows::io::AsRawHandle,
        ptr::{addr_of_mut, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::{CloseHandle, LocalFree},
        Security::{Authorization::*, *},
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };
    // Query the opened handle, so an ACL/path replacement cannot authenticate another file.
    unsafe {
        let mut descriptor = null_mut();
        let mut owner = null_mut();
        let mut acl = null_mut();
        let status = GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut acl,
            null_mut(),
            &mut descriptor,
        );
        if status != 0 {
            return Err(HostError::InvalidInput);
        }
        struct Descriptor(*mut std::ffi::c_void);
        impl Drop for Descriptor {
            fn drop(&mut self) {
                unsafe {
                    LocalFree(self.0);
                }
            }
        }
        let _descriptor = Descriptor(descriptor);
        if owner.is_null() || acl.is_null() {
            return Err(HostError::InvalidInput);
        }
        let mut token = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(HostError::InvalidInput);
        }
        struct Token(*mut std::ffi::c_void);
        impl Drop for Token {
            fn drop(&mut self) {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
        let _token = Token(token);
        let mut size = 0;
        GetTokenInformation(token, TokenUser, null_mut(), 0, &mut size);
        let mut buffer = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
        if GetTokenInformation(
            token,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            size,
            &mut size,
        ) == 0
        {
            return Err(HostError::InvalidInput);
        }
        let user = (*(buffer.as_ptr().cast::<TOKEN_USER>())).User.Sid;
        if EqualSid(owner, user) == 0 {
            return Err(HostError::InvalidInput);
        }
        for index in 0..(*acl).AceCount {
            let mut ace = null_mut();
            if GetAce(acl, index.into(), &mut ace) == 0 {
                return Err(HostError::InvalidInput);
            }
            let header = &*ace.cast::<ACE_HEADER>();
            // Plain allow/deny ACEs only. Unknown/object/callback ACLs fail closed.
            if header.AceType == 1 {
                continue;
            }
            if header.AceType != 0 {
                return Err(HostError::InvalidInput);
            }
            let allowed = ace.cast::<ACCESS_ALLOWED_ACE>();
            let sid = addr_of_mut!((*allowed).SidStart).cast();
            if EqualSid(sid, user) == 0 && IsWellKnownSid(sid, WinLocalSystemSid) == 0 {
                return Err(HostError::InvalidInput);
            }
        }
    }
    Ok(())
}
#[cfg(unix)]
pub(super) fn verify_owner(file: &File) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata().map_err(|_| HostError::InvalidInput)?;
    if m.mode() & 0o077 != 0 || m.uid() != unsafe { libc::getuid() } || m.nlink() != 1 {
        return Err(HostError::InvalidInput);
    }
    Ok(())
}
