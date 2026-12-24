use super::Entry;
use anyhow::{Result, ensure};
use std::{
    ffi::{CStr, CString, c_char, c_void},
    ptr::null_mut,
};

pub(super) fn recycle_item(entry: &Entry) -> Result<()> {
    let path = CString::new(entry.path.as_bytes())?;
    let file = unsafe { g_file_new_for_path(path.as_ptr()) };
    ensure!(!file.is_null(), "Couldn’t open the file.");
    let mut error = null_mut();
    let moved = unsafe { g_file_trash(file, null_mut(), &mut error) };
    unsafe { g_object_unref(file) };
    if !error.is_null() {
        let message = unsafe { CStr::from_ptr((*error).message) }
            .to_string_lossy()
            .into_owned();
        unsafe { g_error_free(error) };
        anyhow::bail!("{message}");
    }
    ensure!(moved != 0, "Couldn’t move the item to Trash.");
    Ok(())
}

#[repr(C)]
struct GError {
    domain: u32,
    code: i32,
    message: *const c_char,
}

#[link(name = "gio-2.0")]
unsafe extern "C" {
    fn g_file_new_for_path(path: *const c_char) -> *mut c_void;
    fn g_file_trash(file: *mut c_void, cancellable: *mut c_void, error: *mut *mut GError) -> i32;
}

#[link(name = "gobject-2.0")]
unsafe extern "C" {
    fn g_object_unref(object: *mut c_void);
}

#[link(name = "glib-2.0")]
unsafe extern "C" {
    fn g_error_free(error: *mut GError);
}
