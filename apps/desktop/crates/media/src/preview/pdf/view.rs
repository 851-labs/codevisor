mod surface;

use super::{Capture, DeviceFile, PREVIEW_EDGE, Position, layout::Layout, page, raster};
use crate::{
    preview::{Phase, Viewer, platform},
    widgets::{button, hint},
};
use anyhow::{Context as _, Result, ensure};
use desktop_ui::{column, row, run};
use gpui::{prelude::*, *};
use gpui_component::{
    Disableable, Sizable,
    button::{Button, ButtonVariants},
};
use gpui_kit_assets::IconName as I;
use std::{collections::BTreeMap, rc::Rc, sync::Arc};

type Tile = Result<Arc<RenderImage>, String>;

pub(in crate::preview) struct Document {
    file: Arc<platform::File>,
    bytes: Option<Arc<Vec<u8>>>,
    sizes: Vec<[f32; 2]>,
    viewport: ScrollHandle,
    layout: Option<Rc<Layout>>,
    drag: Option<Point<Pixels>>,
    tiles: BTreeMap<usize, Tile>,
    loading: Option<(usize, Task<()>)>,
    #[cfg(target_os = "windows")]
    native: Option<platform::PdfSurface>,
}

impl Document {
    pub(in crate::preview) fn open(file: platform::File, cx: &mut Context<Viewer>) -> Box<Self> {
        let mut doc = Box::new(Self {
            file: Arc::new(file),
            bytes: None,
            sizes: Vec::new(),
            viewport: ScrollHandle::new(),
            layout: None,
            drag: None,
            tiles: BTreeMap::new(),
            loading: None,
            #[cfg(target_os = "windows")]
            native: None,
        });
        doc.load(0, cx);
        doc
    }

    fn load(&mut self, index: usize, cx: &mut Context<Viewer>) {
        let file = self.file.clone();
        let bytes = self.bytes.clone();
        let expected = self.sizes.len();
        let source_file = file.clone();
        let work = async move {
            let bytes = match bytes {
                Some(bytes) => bytes,
                None => {
                    let source = DeviceFile::selected(source_file.path.to_path_buf())
                        .context("Reopen this PDF.")?;
                    Arc::new(source.bytes(raster::MAX_PDF_BYTES as u64).await?)
                }
            };
            let frame = page(bytes.clone(), index, PREVIEW_EDGE).await?;
            ensure!(
                if expected == 0 {
                    index == 0 && frame.sizes.len() == frame.count
                } else {
                    frame.count == expected
                },
                "Reopen this PDF."
            );
            Ok((bytes, frame))
        };
        let job = run(cx, work, move |viewer, result, cx| {
            let Phase::Pdf(doc) = &mut viewer.phase else {
                return;
            };
            if !Arc::ptr_eq(&doc.file, &file) || doc.in_flight() != Some(index) {
                return;
            }
            doc.loading = None;
            let tile = result
                .map(|(bytes, frame)| {
                    if doc.bytes.is_none() {
                        doc.bytes = Some(bytes);
                        doc.sizes = frame.sizes;
                    }
                    frame.image
                })
                .map_err(|err| err.to_string());
            if let Some(Ok(old)) = doc.tiles.insert(index, tile) {
                cx.drop_image(old, None);
            }
        });
        self.loading = Some((index, job));
    }

    fn in_flight(&self) -> Option<usize> {
        self.loading.as_ref().map(|(i, _)| *i)
    }

    pub(in crate::preview) fn prepare(&mut self, cx: &mut Context<Viewer>) {
        if self.using_native() || self.sizes.is_empty() {
            return;
        }
        let frame = self.viewport.bounds().size;
        if frame.width <= px(0.) || frame.height <= px(0.) {
            return;
        }
        if self
            .layout
            .as_ref()
            .is_none_or(|layout| layout.frame != frame)
        {
            self.arrange(
                frame,
                self.layout.as_ref().map_or(1., |layout| layout.factor),
                None,
            );
        }
        let wanted = self.layout.as_ref().unwrap().targets();
        self.evict(&wanted, cx);
        if self.in_flight().is_some_and(|i| !wanted.contains(&i)) {
            self.loading = None;
        }
        if self.loading.is_none()
            && let Some(i) = wanted.into_iter().find(|i| !self.tiles.contains_key(i))
        {
            self.load(i, cx);
        }
    }

    pub(in crate::preview) fn evict(&mut self, keep: &[usize], cx: &mut App) {
        self.tiles.retain(|idx, tile| {
            if keep.contains(idx) {
                return true;
            }
            if let Ok(image) = tile {
                cx.drop_image(image.clone(), None);
            }
            false
        });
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

    pub(in crate::preview) fn loading(&self) -> bool {
        !self.using_native()
            && self.layout.as_ref().map_or_else(
                || !self.tiles.contains_key(&0),
                |layout| layout.visible().any(|(i, _)| !self.tiles.contains_key(&i)),
            )
    }

    fn position(&self) -> Option<Position> {
        self.layout.as_ref().map(|layout| layout.current())
    }

    pub(in crate::preview) fn loaded(&self) -> bool {
        self.using_native() || self.tiles.values().any(Result::is_ok)
    }

    pub(in crate::preview) fn visible_pages(&self) -> Vec<u32> {
        if self.using_native() || self.loading() {
            return Vec::new();
        }
        self.layout
            .iter()
            .flat_map(|layout| layout.visible())
            .filter_map(|(i, _)| matches!(self.tiles.get(&i), Some(Ok(_))).then_some(i as u32))
            .collect()
    }

    pub(in crate::preview) fn capture(&self, page: u32) -> Option<Capture> {
        self.visible_pages().contains(&page).then_some(())?;
        Some(Capture {
            bytes: self.bytes.clone()?,
            position: Position::for_page(page as usize, self.sizes.len())?,
        })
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
        let next = position.next(delta);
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
                        doc.go(index, cx);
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
        let body = if self.sizes.is_empty()
            && let Some(Err(message)) = self.tiles.get(&0)
        {
            hint("Page unavailable", message.clone(), I::FileText, cx)
                .child(
                    button("retry-page", "Try Again", true, cx).on_click(cx.listener(
                        move |viewer, _, _, cx| {
                            if let Phase::Pdf(doc) = &mut viewer.phase
                                && doc.sizes.is_empty()
                            {
                                doc.tiles.remove(&0);
                                doc.load(0, cx);
                                cx.notify();
                            }
                        },
                    )),
                )
                .into_any_element()
        } else {
            self.surface(viewer, cx).into_any_element()
        };
        panel
            .child(row().flex_1().min_h_0().w_full().child(body))
            .child(self.controls(cx))
            .into_any_element()
    }
}

impl Viewer {
    pub fn visible_pdf_pages(&self) -> Vec<u32> {
        match &self.phase {
            Phase::Pdf(doc) => doc.visible_pages(),
            _ => Vec::new(),
        }
    }
}
