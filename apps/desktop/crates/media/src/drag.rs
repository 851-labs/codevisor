mod promise;
#[cfg(test)]
mod tests;

use desktop_core::{WorkspaceFile, download_name};
use gpui::{App, ExternalDragPayload, Window};
use promise::Promise;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    ffi::{CStr, CString, OsStr, c_char, c_void},
    os::unix::ffi::OsStrExt,
    path::Path,
};
use tokio::runtime::Handle;

pub fn export(
    file: &WorkspaceFile,
    window: &mut Window,
    cx: &mut App,
) -> Option<ExternalDragPayload> {
    if !file.available() || !download_name::is_portable_component(file.name()) {
        return None;
    }
    let RawWindowHandle::AppKit(view) = HasWindowHandle::window_handle(window).ok()?.as_raw()
    else {
        return None;
    };
    let name = CString::new(file.name()).ok()?;
    let promise = Box::new(Promise::new(file.clone(), Handle::try_current().ok()?));
    let started = unsafe {
        cv_workspace_drag(
            view.ns_view.as_ptr(),
            name.as_ptr(),
            file.is_directory(),
            Box::into_raw(promise).cast(),
            write,
            release,
        )
    };
    if started {
        cx.stop_active_drag(window);
    }
    None
}

unsafe extern "C" fn write(context: *const c_void, destination: *const c_char) -> bool {
    std::panic::catch_unwind(|| {
        let Some(promise) = (unsafe { context.cast::<Promise>().as_ref() }) else {
            return false;
        };
        if destination.is_null() {
            return false;
        }
        let bytes = unsafe { CStr::from_ptr(destination) }.to_bytes();
        promise.deliver(Path::new(OsStr::from_bytes(bytes))).is_ok()
    })
    .unwrap_or(false)
}

unsafe extern "C" fn release(context: *mut c_void) {
    drop(unsafe { Box::from_raw(context.cast::<Promise>()) });
}

unsafe extern "C" {
    fn cv_workspace_drag(
        view: *mut c_void,
        name: *const c_char,
        directory: bool,
        context: *mut c_void,
        write: unsafe extern "C" fn(*const c_void, *const c_char) -> bool,
        release: unsafe extern "C" fn(*mut c_void),
    ) -> bool;
}
