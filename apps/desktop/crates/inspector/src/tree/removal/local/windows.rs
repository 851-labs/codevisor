mod progress;

use super::Entry;
use anyhow::{Result, ensure};
use std::{
    ffi::c_void,
    path::{Component, Path, Prefix},
    ptr::{null, null_mut},
};

type Interface = *mut c_void;
type Status = i32;

const FILE_OPERATION: Guid = guid(0x3ad05575_8857_4850_9277_11b85bdb8e09);
const IID_FILE_OPERATION: Guid = guid(0x947aab5f_0a5c_4c13_b4d6_4bf7836fc9f8);
const IID_SHELL_ITEM: Guid = guid(0x43826d1e_e718_42ee_bc55_a1e261c37bfe);
const COINIT_APARTMENTTHREADED: u32 = 2;
const CLSCTX_INPROC_SERVER: u32 = 1;
const DRIVE_FIXED: u32 = 3;
const FOF_SILENT: u32 = 0x0004;
const FOF_NOERRORUI: u32 = 0x0400;
const FOF_NO_CONNECTED_ELEMENTS: u32 = 0x2000;
const FOF_WANTNUKEWARNING: u32 = 0x4000;
const FOF_NORECURSEREPARSE: u32 = 0x8000;
const FOFX_RECYCLEONDELETE: u32 = 0x0008_0000;
const FOFX_EARLYFAILURE: u32 = 0x0010_0000;
const RECYCLE_FLAGS: u32 = FOFX_RECYCLEONDELETE
    | FOFX_EARLYFAILURE
    | FOF_NOERRORUI
    | FOF_SILENT
    | FOF_WANTNUKEWARNING
    | FOF_NORECURSEREPARSE
    | FOF_NO_CONNECTED_ELEMENTS;

pub(super) fn valid_path(path: &str) -> bool {
    if !matches!(path.as_bytes(), [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic()) {
        return false;
    }
    path[3..].split(['/', '\\']).all(|part| {
        !part.is_empty()
            && !part.ends_with(['.', ' '])
            && !part.contains([':', '<', '>', '"', '|', '?', '*'])
            && !part.chars().any(char::is_control)
            && !reserved_name(part)
    })
}

fn reserved_name(part: &str) -> bool {
    let name = part
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        name.as_str(),
        "AUX" | "CON" | "NUL" | "PRN" | "CONIN$" | "CONOUT$"
    ) {
        return true;
    }
    name.strip_prefix("COM")
        .or_else(|| name.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

pub(super) fn check_volume(root: &Path) -> Result<()> {
    let Some(Component::Prefix(prefix)) = root.components().next() else {
        anyhow::bail!("The Recycle Bin requires a local drive.");
    };
    let (Prefix::Disk(letter) | Prefix::VerbatimDisk(letter)) = prefix.kind() else {
        anyhow::bail!("The Recycle Bin is unavailable for network paths.");
    };
    let drive = [letter as u16, b':' as u16, b'\\' as u16, 0];
    ensure!(
        unsafe { GetDriveTypeW(drive.as_ptr()) } == DRIVE_FIXED,
        "The Recycle Bin requires a local fixed drive."
    );
    Ok(())
}

pub(super) fn recycle_item(entry: &Entry) -> Result<()> {
    let _apartment = Apartment::enter()?;
    let path: Vec<_> = entry
        .path
        .replace('/', "\\")
        .encode_utf16()
        .chain([0])
        .collect();
    let item = ComObject::create(|out| unsafe {
        SHCreateItemFromParsingName(path.as_ptr(), null_mut(), &IID_SHELL_ITEM, out)
    })?;
    let sink = progress::RecycleOnly::new();
    let operation = ComObject::create(|out| unsafe {
        CoCreateInstance(
            &FILE_OPERATION,
            null_mut(),
            CLSCTX_INPROC_SERVER,
            &IID_FILE_OPERATION,
            out,
        )
    })?;
    let methods = unsafe { &**operation.0.cast::<*const FileOperation>() };
    let mut aborted = 0;
    unsafe {
        check((methods.set_operation_flags)(operation.0, RECYCLE_FLAGS))?;
        check((methods.delete_item)(operation.0, item.0, sink.as_raw()))?;
        check((methods.perform_operations)(operation.0))?;
        check((methods.get_any_operations_aborted)(
            operation.0,
            &mut aborted,
        ))?;
    }
    ensure!(
        aborted == 0 && sink.recycled(),
        "Windows couldn’t move the item to the Recycle Bin."
    );
    Ok(())
}

fn check(status: Status) -> Result<()> {
    ensure!(
        status >= 0,
        "Recycle Bin operation failed ({status:#010X})."
    );
    Ok(())
}

struct Apartment;

impl Apartment {
    fn enter() -> Result<Self> {
        check(unsafe { CoInitializeEx(null(), COINIT_APARTMENTTHREADED) })?;
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

struct ComObject(Interface);

impl ComObject {
    fn create(create: impl FnOnce(*mut Interface) -> Status) -> Result<Self> {
        let mut object = null_mut();
        check(create(&mut object))?;
        ensure!(!object.is_null(), "The Windows shell is unavailable.");
        Ok(Self(object))
    }
}

impl Drop for ComObject {
    fn drop(&mut self) {
        let methods = unsafe { &**self.0.cast::<*const Unknown>() };
        unsafe { (methods.release)(self.0) };
    }
}

#[derive(Eq, PartialEq)]
#[repr(C)]
struct Guid {
    first: u32,
    second: u16,
    third: u16,
    last: [u8; 8],
}

const fn guid(value: u128) -> Guid {
    Guid {
        first: (value >> 96) as u32,
        second: (value >> 80) as u16,
        third: (value >> 64) as u16,
        last: (value as u64).to_be_bytes(),
    }
}

#[repr(C)]
struct Unknown {
    query_interface: usize,
    add_ref: usize,
    release: unsafe extern "system" fn(Interface) -> u32,
}

#[repr(C)]
struct FileOperation {
    unknown: Unknown,
    advise: usize,
    unadvise: usize,
    set_operation_flags: unsafe extern "system" fn(Interface, u32) -> Status,
    set_progress_message: usize,
    set_progress_dialog: usize,
    set_properties: usize,
    set_owner_window: usize,
    apply_properties_to_item: usize,
    apply_properties_to_items: usize,
    rename_item: usize,
    rename_items: usize,
    move_item: usize,
    move_items: usize,
    copy_item: usize,
    copy_items: usize,
    delete_item: unsafe extern "system" fn(Interface, Interface, Interface) -> Status,
    delete_items: usize,
    new_item: usize,
    perform_operations: unsafe extern "system" fn(Interface) -> Status,
    get_any_operations_aborted: unsafe extern "system" fn(Interface, *mut i32) -> Status,
}

#[link(name = "ole32")]
unsafe extern "system" {
    fn CoInitializeEx(reserved: *const c_void, flags: u32) -> Status;
    fn CoUninitialize();
    fn CoCreateInstance(
        class: *const Guid,
        outer: Interface,
        context: u32,
        iid: *const Guid,
        out: *mut Interface,
    ) -> Status;
}

#[link(name = "shell32")]
unsafe extern "system" {
    fn SHCreateItemFromParsingName(
        path: *const u16,
        context: Interface,
        iid: *const Guid,
        out: *mut Interface,
    ) -> Status;
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetDriveTypeW(root: *const u16) -> u32;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recycling_rejects_devices_streams_aliases_and_network_paths() {
        for path in [
            r"\\server\share\a",
            r"\\?\C:\repo\a",
            r"C:relative",
            r"C:\repo\Lpt1.txt",
            r"C:\repo\aux",
            r"C:\repo\doc:other",
            r"C:\repo\a.",
            r"C:\repo\dir \a",
            r"C:\repo\..\other",
            r"C:\repo\*.md",
        ] {
            assert!(!valid_path(path), "{path}");
        }
        assert!(valid_path(r"C:\repo\計画 & %doc% (1).md"));
    }
}
