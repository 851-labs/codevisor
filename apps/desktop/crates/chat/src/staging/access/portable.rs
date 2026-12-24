use super::Directory;
use std::{
    fs::{self, File, OpenOptions},
    io,
    path::Path,
};

#[cfg(windows)]
use std::os::windows::fs::OpenOptionsExt;

#[cfg(windows)]
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;

#[cfg(windows)]
pub(super) fn single_link(file: &File) -> io::Result<bool> {
    use std::os::windows::io::{AsRawHandle, RawHandle};

    #[derive(Default)]
    #[repr(C)]
    struct StandardInfo {
        allocation_size: i64,
        end_of_file: i64,
        links: u32,
        delete_pending: u8,
        directory: u8,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandleEx(
            file: RawHandle,
            class: i32,
            info: *mut StandardInfo,
            size: u32,
        ) -> i32;
    }

    const FILE_STANDARD_INFO: i32 = 1;
    let mut info = StandardInfo::default();
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FILE_STANDARD_INFO,
            &mut info,
            size_of::<StandardInfo>() as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(info.links == 1 && info.delete_pending == 0)
}

impl Directory {
    pub(super) fn open_directory(path: &Path) -> io::Result<File> {
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
            const FILE_SHARE_READ_WRITE: u32 = 3;
            options
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
                .share_mode(FILE_SHARE_READ_WRITE);
        }
        options.open(path)
    }

    pub(super) fn open_child(&self, name: &str) -> io::Result<File> {
        Self::open_directory(&self.path.join(name))
    }

    pub(super) fn open_leaf(&self, name: &str, create: bool) -> io::Result<File> {
        let mut options = OpenOptions::new();
        options.read(true).write(create).create_new(create);
        #[cfg(windows)]
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        options.open(self.path.join(name))
    }

    pub(super) fn mkdir(&self, name: &str) -> io::Result<()> {
        fs::create_dir(self.path.join(name))
    }

    pub(super) fn unlink(&self, name: &str, directory: bool) -> io::Result<()> {
        if directory {
            fs::remove_dir(self.path.join(name))
        } else {
            fs::remove_file(self.path.join(name))
        }
    }
}
