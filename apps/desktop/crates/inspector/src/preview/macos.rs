use super::Kind;
use anyhow::{Context as _, Result};
use gpui::{AnyElement, App, IntoElement, NativeView, Window};
use gpui_component::ActiveTheme;
use std::{
    ffi::{CString, c_char, c_void},
    os::unix::ffi::OsStrExt,
    ptr::NonNull,
};
use tempfile::TempPath;

pub(super) fn has_preview(extension: &str) -> bool {
    CString::new(extension).is_ok_and(|name| {
        // SAFETY: The extension is UTF-8 and NUL-terminated for this lookup.
        unsafe { cv_inspector_has_preview(name.as_ptr()) }
    })
}

pub(super) struct File {
    pdf: Option<Pdf>,
    path: TempPath,
}

struct Pdf(NonNull<c_void>);

// SAFETY: The loader transfers sole ownership of an unopened PDFKit document
// to the main thread. Only that thread can install it in a view.
unsafe impl Send for Pdf {}

impl Drop for Pdf {
    fn drop(&mut self) {
        // SAFETY: This releases exactly the retained reference from pdf_read.
        unsafe { cv_inspector_pdf_release(self.0.as_ptr()) };
    }
}

impl File {
    pub fn prepare(path: TempPath, kind: Kind) -> Result<Self> {
        let pdf = if kind == Kind::Pdf {
            let name = CString::new(path.as_os_str().as_bytes())?;
            // SAFETY: PDFKit consumes the file URL synchronously on the loader.
            let document = unsafe { cv_inspector_pdf_read(name.as_ptr()) };
            Some(Pdf(
                NonNull::new(document).context("Couldn’t open this PDF.")?
            ))
        } else {
            None
        };
        Ok(Self { pdf, path })
    }
}

pub(super) struct View {
    native: NativeView,
    _owner: Owner,
    _file: TempPath,
}

struct Owner(NonNull<c_void>);

impl Drop for Owner {
    fn drop(&mut self) {
        // SAFETY: The GPUI thread releases the retained view once, before its file.
        unsafe { cv_inspector_close(self.0.as_ptr()) };
    }
}

impl View {
    pub fn new(file: File, kind: Kind, window: &mut Window, cx: &mut App) -> Result<Self> {
        let path = CString::new(file.path.as_os_str().as_bytes())?;
        // SAFETY: All views are created on the GPUI thread. They retain the
        // document or copy its URL before the borrowed inputs leave this scope.
        let handle = unsafe {
            match kind {
                Kind::Pdf => {
                    cv_inspector_pdf_view(file.pdf.as_ref().context("Missing PDF")?.0.as_ptr())
                }
                Kind::Audio | Kind::Video => cv_inspector_player(path.as_ptr()),
                _ => cv_inspector_quick_look(path.as_ptr()),
            }
        };
        let owner = Owner(NonNull::new(handle).context("Could not create a preview.")?);
        // SAFETY: The returned NSView is retained, unattached and belongs to this window.
        let native = unsafe { NativeView::new(owner.0, window, cx)? };
        native.reserve_action::<crate::keyboard::CloseMedia>();
        native.set_background(cx.theme().background, cx);
        Ok(Self {
            native,
            _owner: owner,
            _file: file.path,
        })
    }

    pub fn element(&self, _: &App) -> AnyElement {
        self.native.clone().into_any_element()
    }
}

unsafe extern "C" {
    fn cv_inspector_has_preview(extension: *const c_char) -> bool;
    fn cv_inspector_pdf_read(path: *const c_char) -> *mut c_void;
    fn cv_inspector_pdf_release(document: *mut c_void);
    fn cv_inspector_pdf_view(document: *mut c_void) -> *mut c_void;
    fn cv_inspector_player(path: *const c_char) -> *mut c_void;
    fn cv_inspector_quick_look(path: *const c_char) -> *mut c_void;
    fn cv_inspector_close(view: *mut c_void);
}

#[cfg(test)]
mod tests {
    use super::{File, Kind};
    use std::fmt::Write;

    fn two_pages() -> String {
        let mut pdf = String::from("%PDF-1.4\n");
        let mut offsets = Vec::new();
        for object in [
            "/Type /Catalog /Pages 2 0 R",
            "/Type /Pages /Kids [3 0 R 4 0 R] /Count 2",
            "/Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources <<>>",
            "/Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Rotate 90 /Resources <<>>",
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
}
