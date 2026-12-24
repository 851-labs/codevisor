use super::{Capture, DeviceFile, PREVIEW_EDGE, Position, page};
use crate::{
    preview::{Phase, Viewer, Zoom, platform},
    widgets::{button, hint},
};
use anyhow::{Context as _, Result};
use desktop_ui::{column, row, run};
use gpui::{prelude::*, *};
use gpui_component::{
    Disableable, Sizable,
    button::{Button, ButtonVariants},
};
use gpui_kit_assets::IconName as I;
use std::sync::Arc;

pub(in crate::preview) struct Document {
    file: Arc<platform::File>,
    current: Option<Rendered>,
    loading: Option<Task<()>>,
    error: Option<(usize, String)>,
    #[cfg(target_os = "windows")]
    native: Option<platform::PdfSurface>,
}

struct Rendered {
    image: Arc<RenderImage>,
    capture: Capture,
}

impl Document {
    pub(in crate::preview) fn open(file: platform::File, cx: &mut Context<Viewer>) -> Self {
        let mut doc = Self {
            file: Arc::new(file),
            current: None,
            loading: None,
            error: None,
            #[cfg(target_os = "windows")]
            native: None,
        };
        doc.load(0, cx);
        doc
    }

    fn load(&mut self, index: usize, cx: &mut Context<Viewer>) {
        if self.loading.is_some() || self.using_native() {
            return;
        }
        self.error = None;
        let file = self.file.clone();
        let bytes = self.current.as_ref().map(|page| page.capture.bytes.clone());
        let work = async move {
            let bytes = match bytes {
                Some(bytes) => bytes,
                None => {
                    let source = DeviceFile::selected(file.path.to_path_buf())
                        .context("Reopen this PDF.")?;
                    Arc::new(source.bytes(super::raster::MAX_PDF_BYTES as u64).await?)
                }
            };
            Self::render(bytes, index).await
        };
        self.loading = Some(run(cx, work, move |viewer, result, cx| {
            let Phase::Pdf(doc) = &mut viewer.phase else {
                return;
            };
            doc.loading = None;
            match result {
                Ok(page) => {
                    if let Some(old) = doc.current.replace(page) {
                        cx.drop_image(old.image, None);
                    }
                    viewer.zoom = Zoom::default();
                }
                Err(error) => doc.error = Some((index, error.to_string())),
            }
        }));
        cx.notify();
    }

    async fn render(bytes: Arc<Vec<u8>>, index: usize) -> Result<Rendered> {
        let rendered = page(bytes.clone(), index, PREVIEW_EDGE).await?;
        let position = Position::for_page(index, rendered.count).context("Missing PDF page.")?;
        Ok(Rendered {
            image: rendered.image,
            capture: Capture { bytes, position },
        })
    }

    fn using_native(&self) -> bool {
        #[cfg(target_os = "windows")]
        {
            self.native.is_some()
        }
        #[cfg(not(target_os = "windows"))]
        {
            false
        }
    }

    pub(in crate::preview) fn image(&self) -> Option<&Arc<RenderImage>> {
        self.current.as_ref().map(|page| &page.image)
    }

    pub(in crate::preview) fn loading(&self) -> bool {
        self.loading.is_some()
    }

    fn position(&self) -> Option<Position> {
        self.current.as_ref().map(|page| page.capture.position)
    }

    pub(in crate::preview) fn capture(&self) -> Option<Capture> {
        if self.using_native() || self.loading() || self.error.is_some() {
            return None;
        }
        let current = self.current.as_ref()?;
        Some(Capture {
            bytes: current.capture.bytes.clone(),
            position: current.capture.position,
        })
    }

    pub(in crate::preview) fn key(&mut self, key: &Keystroke, cx: &mut Context<Viewer>) -> bool {
        if key.modifiers.modified() || self.using_native() {
            return false;
        }
        let Some(pos) = self.position() else {
            return false;
        };
        let target = match key.key.as_str() {
            "pageup" => pos.next(-1),
            "pagedown" => pos.next(1),
            "home" => Some(0),
            "end" => Some(pos.count - 1),
            _ => return false,
        };
        if let Some(index) = target.filter(|&index| index != pos.index) {
            self.load(index, cx);
        }
        true
    }

    fn controls(&self, cx: &Context<Viewer>) -> Div {
        let file = self.file.clone();
        let mut bar = row().w_full().flex_none().px(px(6.)).py(px(4.)).gap(px(4.));
        if let Some(pos) = self.position().filter(|_| !self.using_native()) {
            bar = bar
                .child(self.arrow(pos, -1, cx))
                .child(div().text_size(px(12.)).child(pos.title()))
                .child(self.arrow(pos, 1, cx));
        }
        bar = bar.child(div().flex_1());
        #[cfg(target_os = "windows")]
        {
            let label = if self.using_native() {
                "Page View"
            } else {
                "PDF Tools"
            };
            bar = bar.child(button("pdf-tools", label, false, cx).on_click(cx.listener(
                |viewer, _, window, cx| {
                    if let Phase::Pdf(doc) = &mut viewer.phase {
                        if doc.native.take().is_none() {
                            doc.native = platform::PdfSurface::new(&doc.file, window, cx);
                        }
                        cx.notify();
                    }
                },
            )));
        }
        bar.child(
            button("open-pdf", "Open in System Viewer", true, cx)
                .on_click(move |_, _, cx| cx.open_with_system(&file.path)),
        )
    }

    fn arrow(
        &self,
        position: Position,
        delta: isize,
        cx: &Context<Viewer>,
    ) -> impl IntoElement + use<> {
        let (name, label, glyph) = if delta < 0 {
            ("pdf-prev", "Previous Page", I::ChevronLeft)
        } else {
            ("pdf-next", "Next Page", I::ChevronRight)
        };
        let next = position.next(delta).filter(|_| !self.loading());
        Button::new(name)
            .ghost()
            .small()
            .icon(glyph)
            .tooltip(label)
            .accessibility_label(label)
            .disabled(next.is_none())
            .when_some(next, |button, index| {
                button.on_click(cx.listener(move |viewer, _, _, cx| {
                    if let Phase::Pdf(doc) = &mut viewer.phase
                        && doc.position() == Some(position)
                    {
                        doc.load(index, cx);
                    }
                }))
            })
    }

    pub(in crate::preview) fn element(&self, viewer: &Viewer, cx: &Context<Viewer>) -> AnyElement {
        let panel = column().size_full().min_w_0().min_h_0().overflow_hidden();
        #[cfg(target_os = "windows")]
        if let Some(native) = &self.native {
            return panel
                .child(
                    div()
                        .flex_1()
                        .w_full()
                        .min_h_0()
                        .when(!viewer.obstructed, |body| body.child(native.element())),
                )
                .child(self.controls(cx))
                .into_any_element();
        }
        let body = if let Some((index, message)) = &self.error {
            let target = *index;
            hint("Page unavailable", message.clone(), I::FileText, cx)
                .child(
                    button("retry-page", "Try Again", true, cx).on_click(cx.listener(
                        move |viewer, _, _, cx| {
                            if let Phase::Pdf(doc) = &mut viewer.phase {
                                doc.load(target, cx);
                            }
                        },
                    )),
                )
                .into_any_element()
        } else if self.loading() {
            viewer.status(None, cx).into_any_element()
        } else if let Some(page) = self.image() {
            viewer.picture(page.clone(), cx)
        } else {
            viewer
                .status(Some("Reopen this document."), cx)
                .into_any_element()
        };
        panel
            .child(row().flex_1().min_h_0().w_full().child(body))
            .child(self.controls(cx))
            .into_any_element()
    }
}

impl Viewer {
    pub fn capture(&self, page: Option<u32>) -> Option<Capture> {
        let Phase::Pdf(doc) = &self.phase else {
            return None;
        };
        let capture = doc.capture()?;
        (page? as usize == capture.position.index).then_some(capture)
    }

    pub fn visible_pdf_pages(&self) -> Vec<u32> {
        match &self.phase {
            Phase::Pdf(doc) => doc
                .capture()
                .map(|p| p.position.index as u32)
                .into_iter()
                .collect(),
            _ => Vec::new(),
        }
    }
}
