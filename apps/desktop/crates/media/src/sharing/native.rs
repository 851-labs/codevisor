use super::item::Item;
use anyhow::{Context, Result, ensure};
use gpui::Window;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    ffi::{CString, c_char, c_void},
    os::unix::ffi::OsStrExt,
};

pub(super) fn present(item: Item, window: &Window) -> Result<()> {
    let RawWindowHandle::AppKit(view) = HasWindowHandle::window_handle(window)?.as_raw() else {
        anyhow::bail!("The sharing window is unavailable.")
    };
    let path = CString::new(item.path.as_os_str().as_bytes()).context("Invalid sharing file.")?;
    let offered = unsafe {
        cv_share_file(
            view.ns_view.as_ptr(),
            path.as_ptr(),
            Box::into_raw(Box::new(item)).cast(),
            release,
        )
    };
    ensure!(offered, "Couldn’t open the Mac sharing menu.");
    Ok(())
}

pub(super) fn finish() {
    unsafe { cv_finish_sharing() }
}

pub(super) unsafe extern "C" fn release(context: *mut c_void) {
    drop(unsafe { Box::from_raw(context.cast::<Item>()) });
}

unsafe extern "C" {
    fn cv_share_file(
        view: *mut c_void,
        path: *const c_char,
        context: *mut c_void,
        release: unsafe extern "C" fn(*mut c_void),
    ) -> bool;
    fn cv_finish_sharing();
}
