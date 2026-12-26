pub(super) use super::snapshot::poster;
use super::{
    DeviceFile, Kind,
    device::ATTACHMENT_LIMIT,
    load::{self, DOCUMENT_LIMIT},
    snapshot::Capture,
    video::{self, Time},
};
use anyhow::{Context as _, Result, ensure};
use gpui::{AnyElement, App, Context, NativeView, Task, Window};
use gpui_component::ActiveTheme;
use std::{
    ffi::{CString, c_char, c_void},
    os::fd::{AsRawFd, FromRawFd},
    os::unix::ffi::OsStrExt,
    path::Path,
    ptr::NonNull,
    sync::Arc,
};
use tempfile::TempPath;
use tokio::sync::oneshot;

pub(super) fn has_preview(extension: &str) -> bool {
    CString::new(extension).is_ok_and(|name| unsafe { cv_inspector_has_preview(name.as_ptr()) })
}

pub(super) struct File {
    pdf: Option<Pdf>,
    source: Arc<Staged>,
}

pub(super) struct Staged {
    pub media: Media,
    path: TempPath,
}

pub(super) enum Media {
    Pdf(Asset),
    Video(Asset),
    Other,
}

pub(super) struct Asset(NonNull<c_void>);

unsafe impl Send for Asset {}
unsafe impl Sync for Asset {}

impl Asset {
    pub fn ptr(&self) -> *mut c_void {
        self.0.as_ptr()
    }
}

impl Drop for Asset {
    fn drop(&mut self) {
        unsafe { cv_inspector_release(self.ptr()) };
    }
}

struct Pdf(NonNull<c_void>);

unsafe impl Send for Pdf {}

impl Drop for Pdf {
    fn drop(&mut self) {
        unsafe { cv_inspector_release(self.0.as_ptr()) };
    }
}

fn local_path(path: &Path) -> Result<CString> {
    ensure!(DeviceFile::accepts(path), "Invalid preview path");
    let path = if path.starts_with("/var") || path.starts_with("/tmp") {
        Path::new("/private").join(path.strip_prefix("/")?)
    } else {
        path.to_owned()
    };
    CString::new(path.as_os_str().as_bytes()).context("Invalid preview path")
}

pub(super) fn open_local(path: &Path) -> Result<std::fs::File> {
    let name = local_path(path)?;
    let fd = unsafe { cv_inspector_open_local(name.as_ptr()) };
    ensure!(fd >= 0, "Choose a regular local file.");
    Ok(unsafe { std::fs::File::from_raw_fd(fd) })
}

impl Staged {
    pub fn read(path: TempPath, kind: Kind) -> Result<Self> {
        let media = match kind {
            Kind::Pdf | Kind::Video => Self::asset(&path, kind)?,
            _ => Media::Other,
        };
        Ok(Self { media, path })
    }

    fn asset(path: &Path, kind: Kind) -> Result<Media> {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .context("Invalid preview file")?;
        ensure!(Kind::media(name) == Some(kind), "Invalid preview type");
        let file = open_local(path)?;
        let length = file.metadata()?.len();
        if kind == Kind::Pdf {
            load::check_size(length, DOCUMENT_LIMIT)?;
            let data = unsafe { cv_inspector_pdf_data(file.as_raw_fd(), length) };
            return Ok(Media::Pdf(Asset(
                NonNull::new(data).context("Couldn’t open this PDF.")?,
            )));
        }
        load::check_size(length, ATTACHMENT_LIMIT)?;
        video::validate(&file, &crate::paths::extension(name))?;
        let path = local_path(path)?;
        let movie = unsafe { cv_inspector_video_read(path.as_ptr(), file.as_raw_fd()) };
        Ok(Media::Video(Asset(
            NonNull::new(movie).context("Couldn’t open this video.")?,
        )))
    }
}

impl File {
    pub fn prepare(path: TempPath, kind: Kind) -> Result<Self> {
        let source = Arc::new(Staged::read(path, kind)?);
        let pdf = if let Media::Pdf(data) = &source.media {
            let document = unsafe { cv_inspector_pdf_read(data.ptr()) };
            Some(Pdf(
                NonNull::new(document).context("Couldn’t open this PDF.")?
            ))
        } else {
            None
        };
        Ok(Self { pdf, source })
    }
}

pub(super) struct View {
    native: desktop_ui::EmbeddedView,
    _readiness: Option<Task<()>>,
    owner: Owner,
    source: Arc<Staged>,
}

struct Owner(NonNull<c_void>);

impl Drop for Owner {
    fn drop(&mut self) {
        unsafe { cv_inspector_close(self.0.as_ptr()) };
    }
}

impl View {
    pub fn new(
        file: File,
        kind: Kind,
        window: &mut Window,
        cx: &mut Context<super::Viewer>,
    ) -> Result<Self> {
        let path = CString::new(file.source.path.as_os_str().as_bytes())?;
        let handle = unsafe {
            match (&file.source.media, kind) {
                (Media::Pdf(_), Kind::Pdf) => {
                    cv_inspector_pdf_view(file.pdf.as_ref().context("Missing PDF")?.0.as_ptr())
                }
                (Media::Video(asset), Kind::Video) => cv_inspector_video_player(asset.ptr()),
                (Media::Other, Kind::Audio) => cv_inspector_player(path.as_ptr()),
                (Media::Other, Kind::Image | Kind::QuickLook) => {
                    cv_inspector_quick_look(path.as_ptr())
                }
                _ => anyhow::bail!("Invalid preview type"),
            }
        };
        let owner = Owner(NonNull::new(handle).context("Could not create a preview.")?);
        let native = unsafe { NativeView::new(owner.0, window, cx)? };
        native.reserve_action::<crate::keyboard::CloseMedia>();
        native.set_background(cx.theme().background, cx);
        Ok(Self {
            native: desktop_ui::EmbeddedView::new(native, window, cx),
            _readiness: (kind == Kind::Video).then(|| watch_video(&owner, cx)),
            owner,
            source: file.source,
        })
    }

    pub fn element(&self, _: &App) -> AnyElement {
        self.native.element()
    }

    pub fn can_capture(&self) -> bool {
        match &self.source.media {
            Media::Pdf(_) => unsafe { cv_inspector_pdf_unlocked(self.owner.0.as_ptr()) },
            Media::Video(asset) => unsafe {
                cv_inspector_video_ready(self.owner.0.as_ptr(), asset.ptr())
            },
            Media::Other => false,
        }
    }

    pub fn visible_pages(&self) -> Vec<u32> {
        if !matches!(self.source.media, Media::Pdf(_)) {
            return Vec::new();
        }
        let mut indices = [0; 64];
        let count = unsafe {
            cv_inspector_visible_pages(self.owner.0.as_ptr(), indices.as_mut_ptr(), indices.len())
        };
        let mut pages = indices.get(..count).unwrap_or_default().to_vec();
        pages.sort_unstable();
        pages.dedup();
        pages
    }

    pub(super) fn pdf_key(&self, key: super::pdf_key::PdfKey) -> bool {
        matches!(self.source.media, Media::Pdf(_))
            && unsafe { cv_inspector_pdf_key(self.owner.0.as_ptr(), key as u8) }
    }

    pub fn show_frame(&self, source: &Arc<Staged>, time: Time) {
        if Arc::ptr_eq(&self.source, source)
            && let Media::Video(asset) = &source.media
        {
            unsafe { cv_inspector_show_frame(self.owner.0.as_ptr(), asset.ptr(), time) }
        }
    }

    pub fn capture(&self, page: Option<u32>) -> Option<Capture> {
        match (&self.source.media, page) {
            (Media::Pdf(_), Some(index)) if self.visible_pages().contains(&index) => {
                Some(Capture::page(self.source.clone(), index))
            }
            (Media::Video(asset), None) => {
                let mut time = Time::default();
                let mut duration = Time::default();
                let paused = unsafe {
                    cv_inspector_pause(self.owner.0.as_ptr(), asset.ptr(), &mut time, &mut duration)
                };
                if !paused {
                    return None;
                }
                Some(Capture::frame(
                    self.source.clone(),
                    time.bounded(duration)?,
                    duration,
                ))
            }
            _ => None,
        }
    }
}

fn watch_video(view: &Owner, cx: &mut Context<super::Viewer>) -> Task<()> {
    unsafe extern "C" fn notify(context: *mut c_void) {
        let sender = unsafe { Box::from_raw(context.cast::<oneshot::Sender<()>>()) };
        let _ = sender.send(());
    }
    let (sender, receiver) = oneshot::channel::<()>();
    let context = Box::into_raw(Box::new(sender)).cast();
    unsafe { cv_inspector_watch_video(view.0.as_ptr(), context, notify) };
    cx.spawn(async move |viewer, cx| {
        if receiver.await.is_ok() {
            let _ = viewer.update(cx, |_, cx| cx.notify());
        }
    })
}

unsafe extern "C" {
    fn cv_inspector_has_preview(extension: *const c_char) -> bool;
    fn cv_inspector_open_local(path: *const c_char) -> i32;
    fn cv_inspector_pdf_data(fd: i32, length: u64) -> *mut c_void;
    fn cv_inspector_pdf_read(data: *mut c_void) -> *mut c_void;
    fn cv_inspector_release(object: *mut c_void);
    fn cv_inspector_pdf_view(document: *mut c_void) -> *mut c_void;
    fn cv_inspector_pdf_unlocked(view: *mut c_void) -> bool;
    fn cv_inspector_pdf_key(view: *mut c_void, key: u8) -> bool;
    fn cv_inspector_visible_pages(view: *mut c_void, indices: *mut u32, capacity: usize) -> usize;
    fn cv_inspector_video_read(path: *const c_char, fd: i32) -> *mut c_void;
    fn cv_inspector_video_player(asset: *mut c_void) -> *mut c_void;
    fn cv_inspector_watch_video(
        view: *mut c_void,
        context: *mut c_void,
        notify: unsafe extern "C" fn(*mut c_void),
    );
    fn cv_inspector_video_ready(view: *mut c_void, asset: *mut c_void) -> bool;
    fn cv_inspector_show_frame(view: *mut c_void, asset: *mut c_void, time: Time);
    fn cv_inspector_pause(
        view: *mut c_void,
        asset: *mut c_void,
        time: *mut Time,
        duration: *mut Time,
    ) -> bool;
    fn cv_inspector_player(path: *const c_char) -> *mut c_void;
    fn cv_inspector_quick_look(path: *const c_char) -> *mut c_void;
    fn cv_inspector_close(view: *mut c_void);
}

#[cfg(test)]
mod tests {
    use super::{Capture, DeviceFile, File, Kind};
    use std::fmt::Write;

    fn two_pages() -> String {
        let mut pdf = String::from("%PDF-1.4\n");
        let mut offsets = Vec::new();
        for object in [
            "/Type /Catalog /Pages 2 0 R",
            "/Type /Pages /Kids [3 0 R 4 0 R] /Count 2",
            "/Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources <<>>",
            "/Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /CropBox [20 50 220 150] /Rotate 90 /Resources <<>>",
        ] {
            offsets.push(pdf.len());
            writeln!(pdf, "{} 0 obj\n<< {object} >>\nendobj", offsets.len()).unwrap();
        }
        let start = pdf.len();
        pdf.push_str("xref\n0 5\n0000000000 65535 f \n");
        for offset in offsets {
            writeln!(pdf, "{offset:010} 00000 n ").unwrap();
        }
        writeln!(
            pdf,
            "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF"
        )
        .unwrap();
        pdf
    }

    #[test]
    fn pdfkit_prepares_a_document_off_thread_and_retains_the_file_until_release() {
        let file = tempfile::Builder::new()
            .suffix(".pdf")
            .tempfile()
            .unwrap()
            .into_temp_path();
        let path = file.to_path_buf();
        std::fs::write(&file, two_pages()).unwrap();
        let loaded = std::thread::spawn(move || File::prepare(file, Kind::Pdf))
            .join()
            .unwrap()
            .unwrap();
        assert!(loaded.pdf.is_some());
        assert!(path.exists());
        drop(loaded);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn posters_fit_the_first_page_and_markup_captures_the_selected_rotated_crop() {
        let file = tempfile::Builder::new()
            .suffix(".pdf")
            .tempfile()
            .unwrap()
            .into_temp_path();
        let path = file.to_path_buf();
        std::fs::write(&file, two_pages()).unwrap();
        let device = DeviceFile::selected(path.clone()).unwrap();
        let poster = device.thumbnail(Kind::Pdf, 1024).await.unwrap();
        assert_eq!(
            (poster.size(0).width.0, poster.size(0).height.0),
            (360, 480)
        );
        let loaded = tokio::task::spawn_blocking(move || File::prepare(file, Kind::Pdf))
            .await
            .unwrap()
            .unwrap();
        assert!(
            Capture::page(loaded.source.clone(), 2)
                .render()
                .await
                .is_err()
        );
        let page = Capture::page(loaded.source.clone(), 1);
        drop(loaded);
        assert!(path.exists());
        let snapshot = page.render().await.unwrap();
        assert_eq!(snapshot.context, "page 2");
        let size = snapshot.image.size(0);
        assert_eq!((size.width.0, size.height.0), (300, 600));
        assert_eq!(&snapshot.image.as_bytes(0).unwrap()[..4], &[255; 4]);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn automatic_native_previews_reject_redirected_device_paths() {
        let directory = tempfile::tempdir().unwrap();
        let real = directory.path().join("paper.pdf");
        std::fs::write(&real, two_pages()).unwrap();
        let link = directory.path().join("link.pdf");
        let folder = directory.path().join("alias");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        std::os::unix::fs::symlink(directory.path(), &folder).unwrap();
        for path in [link, folder.join("paper.pdf")] {
            let device = DeviceFile::selected(path).unwrap();
            assert!(device.thumbnail(Kind::Pdf, 480).await.is_err());
        }
    }
}
