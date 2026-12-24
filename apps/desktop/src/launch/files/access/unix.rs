use super::Directory;
use std::{
    ffi::{CString, OsStr, c_char, c_int},
    fs::File,
    io,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::ffi::OsStrExt,
    },
    path::{Component, Path},
};

#[cfg(target_os = "macos")]
mod flags {
    pub type Mode = u16;
    pub const O_CLOEXEC: i32 = 0x01000000;
    pub const O_NOFOLLOW: i32 = 0x0100;
    pub const O_NONBLOCK: i32 = 0x0004;
    pub const O_DIRECTORY: i32 = 0x00100000;
    pub const O_CREAT: i32 = 0x0200;
    pub const O_EXCL: i32 = 0x0800;
    pub const AT_REMOVEDIR: i32 = 0x0080;
}

#[cfg(target_os = "linux")]
mod flags {
    pub type Mode = u32;
    pub const O_CLOEXEC: i32 = 0x80000;
    pub const O_NONBLOCK: i32 = 0x800;
    pub const O_CREAT: i32 = 0x40;
    pub const O_EXCL: i32 = 0x80;
    pub const AT_REMOVEDIR: i32 = 0x200;
    const ARM: bool = cfg!(any(target_arch = "arm", target_arch = "aarch64"));
    pub const O_NOFOLLOW: i32 = if ARM { 0x8000 } else { 0x20000 };
    pub const O_DIRECTORY: i32 = if ARM { 0x4000 } else { 0x10000 };
}

use flags::*;

unsafe extern "C" {
    fn openat(fd: c_int, path: *const c_char, flags: c_int, ...) -> c_int;
    fn mkdirat(fd: c_int, path: *const c_char, mode: Mode) -> c_int;
    fn unlinkat(fd: c_int, path: *const c_char, flags: c_int) -> c_int;
}

impl Directory {
    pub(super) fn open_directory(path: &Path) -> io::Result<File> {
        let mut folder = File::open("/")?;
        for component in path.components() {
            if let Component::Normal(name) = component {
                folder = open(&folder, name, O_DIRECTORY)?;
            }
        }
        Ok(folder)
    }

    pub(super) fn open_child(&self, name: &str) -> io::Result<File> {
        open(&self.handle, name.as_ref(), O_DIRECTORY)
    }

    pub(super) fn open_leaf(&self, name: &str, create: bool) -> io::Result<File> {
        const O_RDWR: i32 = 2;
        let flags = if create { O_RDWR | O_CREAT | O_EXCL } else { 0 };
        open(&self.handle, name.as_ref(), flags)
    }

    pub(super) fn mkdir(&self, name: &str) -> io::Result<()> {
        let name = CString::new(name)?;
        let result = unsafe { mkdirat(self.handle.as_raw_fd(), name.as_ptr(), 0o700) };
        check(result)
    }

    pub(super) fn unlink(&self, name: &str, directory: bool) -> io::Result<()> {
        let name = CString::new(name)?;
        let flags = if directory { AT_REMOVEDIR } else { 0 };
        let result = unsafe { unlinkat(self.handle.as_raw_fd(), name.as_ptr(), flags) };
        check(result)
    }
}

fn open(directory: &File, name: &OsStr, flags: i32) -> io::Result<File> {
    let name = CString::new(name.as_bytes())?;
    let flags = flags | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC;
    let fd = unsafe { openat(directory.as_raw_fd(), name.as_ptr(), flags, 0o600 as c_int) };
    check(fd)?;
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn check(result: c_int) -> io::Result<()> {
    if result == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
