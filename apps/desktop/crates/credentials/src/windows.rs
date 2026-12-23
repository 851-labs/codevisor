use super::{Backend, Failure, Key, Operation, Reply, Secret};
use std::{ptr, slice};
use windows_sys::Win32::{
    Foundation::{ERROR_NOT_FOUND, GetLastError},
    Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree,
        CredReadW, CredWriteW,
    },
};
use zeroize::Zeroize;

impl Backend {
    pub(super) fn execute(&mut self, key: Key, operation: Operation) -> Reply {
        match operation {
            Operation::Get => read(&key).map(Some),
            Operation::Set(bytes) => write(&key, bytes).map(|_| None),
            Operation::Delete => {
                let target = target_name(&key);
                // SAFETY: target is a live, NUL-terminated UTF-16 string.
                check(unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) })?;
                Ok(None)
            }
        }
    }
}

fn target_name(key: &Key) -> Vec<u16> {
    format!("{}/{}\0", key.service, key.account)
        .encode_utf16()
        .collect()
}

fn read(key: &Key) -> Result<Secret, Failure> {
    let target = target_name(key);
    let mut raw = ptr::null_mut();
    // SAFETY: target is NUL-terminated and raw receives the single CredFree allocation.
    check(unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) })?;
    // SAFETY: on success the blob belongs to the returned credential until CredFree.
    unsafe {
        let credential = &*raw;
        let size = credential.CredentialBlobSize as usize;
        let secret = if size == 0 {
            Secret::default()
        } else {
            let bytes = slice::from_raw_parts_mut(credential.CredentialBlob, size);
            let secret = Secret::new(bytes.to_vec());
            bytes.zeroize();
            secret
        };
        CredFree(raw.cast());
        Ok(secret)
    }
}

fn write(key: &Key, mut bytes: Secret) -> Result<(), Failure> {
    let mut target = target_name(key);
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        CredentialBlob: if bytes.is_empty() {
            ptr::null_mut()
        } else {
            bytes.as_mut_ptr()
        },
        CredentialBlobSize: bytes.len().try_into().map_err(|_| Failure::Unavailable)?,
        ..Default::default()
    };
    // SAFETY: the NUL-terminated target and bounded blob live through this call.
    check(unsafe { CredWriteW(&credential, 0) })
}

fn check(success: i32) -> Result<(), Failure> {
    if success != 0 {
        return Ok(());
    }
    // SAFETY: read the calling thread's error immediately after the failed call.
    match unsafe { GetLastError() } {
        ERROR_NOT_FOUND => Err(Failure::Missing),
        _ => Err(Failure::Unavailable),
    }
}
