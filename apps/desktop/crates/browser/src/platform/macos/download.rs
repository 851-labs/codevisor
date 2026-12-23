use super::{Event, Events, string};
use crate::downloads::{Progress, Transfer};
use std::{
    ffi::{CString, c_char, c_void},
    os::unix::ffi::OsStrExt,
    path::Path,
    ptr::NonNull,
};

struct Download(NonNull<c_void>);

impl Transfer for Download {
    fn start(&mut self, path: &Path) -> bool {
        let Ok(path) = CString::new(path.as_os_str().as_bytes()) else {
            return false;
        };
        // SAFETY: The native transfer owns the single-use WebKit reply and copies the path.
        unsafe { cvb_download_start(self.0.as_ptr(), path.as_ptr()) }
    }

    fn progress(&self) -> Progress {
        let (mut received, mut total) = (0, 0);
        // SAFETY: This retained transfer is main-thread confined, both out pointers are live.
        match unsafe { cvb_download_progress(self.0.as_ptr(), &mut received, &mut total) } {
            0 => Progress::Receiving {
                received: received.max(0) as u64,
                total: total.max(0) as u64,
            },
            1 => Progress::Complete,
            2 => Progress::Canceled,
            _ => Progress::Failed,
        }
    }
}

impl Drop for Download {
    fn drop(&mut self) {
        // SAFETY: Consume the +1 native transfer exactly once, including canceled prompts.
        unsafe { cvb_download_release(self.0.as_ptr()) };
    }
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_download(
    events: &Events,
    handle: NonNull<c_void>,
    source: *const c_char,
    name: *const c_char,
) {
    // SAFETY: The borrowed NSString lives until this callback returns.
    let name = unsafe { string(name) };
    let source = unsafe { string(source) };
    events.download(&source, name, Box::new(Download(handle)));
}

#[unsafe(no_mangle)]
extern "C" fn cvb_download_failed(events: &Events) {
    events.send(Event::DownloadFailed);
}

pub(crate) fn finished(path: &Path) {
    if let Ok(path) = CString::new(path.as_os_str().as_bytes()) {
        // SAFETY: Foundation copies the path synchronously.
        unsafe { cvb_download_finished(path.as_ptr()) };
    }
}

unsafe extern "C" {
    fn cvb_download_start(handle: *mut c_void, path: *const c_char) -> bool;
    fn cvb_download_progress(handle: *mut c_void, received: *mut i64, total: *mut i64) -> i32;
    fn cvb_download_release(handle: *mut c_void);
    fn cvb_download_finished(path: *const c_char);
}
