use std::{
    ffi::CStr,
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr::null_mut,
};
use tokio::net::windows::named_pipe::{NamedPipeClient, NamedPipeServer, ServerOptions};
use windows_sys::Win32::{
    Foundation::{ERROR_SUCCESS, HLOCAL, LocalFree},
    Security::{
        Authorization::{
            ConvertSidToStringSidA, ConvertStringSecurityDescriptorToSecurityDescriptorA,
            GetSecurityInfo, SDDL_REVISION_1, SE_KERNEL_OBJECT,
        },
        GetTokenInformation, OWNER_SECURITY_INFORMATION, PSID, SECURITY_ATTRIBUTES,
        SECURITY_MAX_SID_SIZE, TOKEN_QUERY, TOKEN_USER, TokenUser,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

#[repr(C)]
struct UserInfo {
    token: TOKEN_USER,
    sid: [u8; SECURITY_MAX_SID_SIZE as usize],
}

pub(super) fn user() -> io::Result<String> {
    let mut handle = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut handle) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut info = UserInfo {
        token: TOKEN_USER::default(),
        sid: [0; SECURITY_MAX_SID_SIZE as usize],
    };
    let mut size = 0;
    let ok = unsafe {
        GetTokenInformation(
            handle.as_raw_handle(),
            TokenUser,
            (&raw mut info).cast(),
            size_of::<UserInfo>() as u32,
            &mut size,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    sid_string(info.token.User.Sid)
}

pub(super) fn create(name: &str, user: &str, first: bool) -> io::Result<NamedPipeServer> {
    let acl = format!("O:{user}D:P(A;;GA;;;{user})\0");
    let mut descriptor = Local(null_mut());
    let ok = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorA(
            acl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor.0,
            null_mut(),
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor.0,
        bInheritHandle: 0,
    };
    unsafe {
        ServerOptions::new()
            .reject_remote_clients(true)
            .first_pipe_instance(first)
            .create_with_security_attributes_raw(name, (&raw mut attributes).cast())
    }
}

pub(super) fn verify_owner(client: &NamedPipeClient, user: &str) -> io::Result<()> {
    let mut owner = null_mut();
    let mut descriptor = Local(null_mut());
    let result = unsafe {
        GetSecurityInfo(
            client.as_raw_handle(),
            SE_KERNEL_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            null_mut(),
            null_mut(),
            &mut descriptor.0,
        )
    };
    if result != ERROR_SUCCESS {
        return Err(io::Error::from_raw_os_error(result as i32));
    }
    if sid_string(owner)? != user {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

fn sid_string(sid: PSID) -> io::Result<String> {
    if sid.is_null() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut text = null_mut();
    if unsafe { ConvertSidToStringSidA(sid, &mut text) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let text = Local(text.cast());
    unsafe { CStr::from_ptr(text.0.cast()) }
        .to_str()
        .map(String::from)
        .map_err(|_| io::ErrorKind::InvalidData.into())
}

struct Local(HLOCAL);

impl Drop for Local {
    fn drop(&mut self) {
        unsafe { LocalFree(self.0) };
    }
}
