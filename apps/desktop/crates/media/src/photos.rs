use anyhow::{Context, Result, ensure};
use gpui::{App, Image, ImageFormat, Window};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    cell::RefCell,
    ffi::{CStr, c_char, c_void},
    ptr::NonNull,
    rc::Rc,
    sync::Arc,
};
use tokio::sync::oneshot;

pub struct Photos {
    pub images: Vec<(String, Arc<Image>)>,
    pub skipped: usize,
}

struct Selection {
    items: Vec<Vec<u8>>,
    remaining: usize,
    limit: usize,
    done: Option<oneshot::Sender<Option<String>>>,
}

impl Selection {
    fn take(&mut self, bytes: &[u8]) -> bool {
        if self.done.is_none() || self.items.len() >= self.limit {
            return false;
        }
        if bytes.len() > self.remaining || bytes.is_empty() {
            self.items.push(Vec::new());
            return false;
        }
        self.remaining -= bytes.len();
        self.items.push(bytes.to_vec());
        true
    }

    fn finish(&mut self, stamp: Option<String>) {
        if let Some(sender) = self.done.take() {
            if stamp.is_none() {
                self.items.clear();
            }
            let _ = sender.send(stamp);
        }
    }
}

struct Request {
    handle: NonNull<c_void>,
    selection: Rc<RefCell<Selection>>,
}

impl Drop for Request {
    fn drop(&mut self) {
        unsafe { cv_photos_release(self.handle.as_ptr()) }
    }
}

pub fn available() -> bool {
    unsafe { cv_photos_available() }
}

pub fn choose(
    window: &Window,
    cx: &App,
    limit: usize,
    max_bytes: usize,
) -> impl Future<Output = Result<Option<Photos>>> + 'static + use<> {
    let (done, result) = oneshot::channel();
    let selection = Rc::new(RefCell::new(Selection {
        items: Vec::new(),
        remaining: max_bytes,
        limit,
        done: Some(done),
    }));
    let request = (|| -> Result<_> {
        ensure!(limit > 0 && max_bytes > 0, "No space for more photos.");
        let RawWindowHandle::AppKit(view) = HasWindowHandle::window_handle(window)?.as_raw() else {
            anyhow::bail!("The attachment window is unavailable.");
        };
        let handle = unsafe {
            cv_photos_open(
                view.ns_view.as_ptr(),
                limit,
                max_bytes,
                Rc::as_ptr(&selection).cast_mut().cast(),
                receive,
                finish,
            )
        };
        let handle =
            NonNull::new(handle).context("Couldn’t open Photos. Try again or use Files.")?;
        Ok(Request { handle, selection })
    })();
    let background = cx.background_executor().clone();
    async move {
        let request = request?;
        let Some(stamp) = result
            .await
            .context("The Photos picker closed unexpectedly.")?
        else {
            return Ok(None);
        };
        let items = std::mem::take(&mut request.selection.borrow_mut().items);
        drop(request);
        Ok(Some(
            background
                .spawn(async move { prepare(items, &stamp) })
                .await,
        ))
    }
}

fn prepare(items: Vec<Vec<u8>>, stamp: &str) -> Photos {
    let total = items.len();
    let images: Vec<_> = items
        .into_iter()
        .enumerate()
        .filter_map(|(index, bytes)| {
            let format = match image::guess_format(&bytes).ok()? {
                image::ImageFormat::Png => ImageFormat::Png,
                image::ImageFormat::Jpeg => ImageFormat::Jpeg,
                image::ImageFormat::Gif => ImageFormat::Gif,
                image::ImageFormat::WebP => ImageFormat::Webp,
                _ => return None,
            };
            let number = if total > 1 {
                format!(" {}", index + 1)
            } else {
                String::new()
            };
            let name = format!("Photo {stamp}{number}.{}", format.extension());
            Some((name, Arc::new(Image::from_bytes(format, bytes))))
        })
        .collect();
    Photos {
        skipped: total - images.len(),
        images,
    }
}

unsafe extern "C" fn receive(context: *mut c_void, data: *const u8, len: usize) -> bool {
    let mut selection = unsafe { &*context.cast::<RefCell<Selection>>() }.borrow_mut();
    let bytes = if !data.is_null() && len <= selection.remaining {
        unsafe { std::slice::from_raw_parts(data, len) }
    } else {
        &[]
    };
    selection.take(bytes)
}

unsafe extern "C" fn finish(context: *mut c_void, stamp: *const c_char) {
    let mut selection = unsafe { &*context.cast::<RefCell<Selection>>() }.borrow_mut();
    let stamp = (!stamp.is_null()).then(|| {
        unsafe { CStr::from_ptr(stamp) }
            .to_string_lossy()
            .into_owned()
    });
    selection.finish(stamp);
}

unsafe extern "C" {
    fn cv_photos_available() -> bool;
    fn cv_photos_open(
        view: *mut c_void,
        limit: usize,
        max_bytes: usize,
        context: *mut c_void,
        receive: unsafe extern "C" fn(*mut c_void, *const u8, usize) -> bool,
        finish: unsafe extern "C" fn(*mut c_void, *const c_char),
    ) -> *mut c_void;
    fn cv_photos_release(handle: *mut c_void);
}

#[cfg(test)]
mod tests;
