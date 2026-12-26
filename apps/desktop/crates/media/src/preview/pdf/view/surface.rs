use super::{Document, Layout, Phase, Viewer, button};
use crate::preview::pdf::layout::{MAX_ZOOM, MIN_ZOOM};
use desktop_ui::column;
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme,
    scroll::{Scrollbar, ScrollbarHandle},
};
use std::rc::Rc;

#[derive(Clone)]
struct Scroll {
    viewport: ScrollHandle,
    layout: Rc<Layout>,
}

impl ScrollbarHandle for Scroll {
    fn viewport_bounds(&self) -> Bounds<Pixels> {
        self.viewport.bounds()
    }
    fn content_size(&self) -> Size<Pixels> {
        self.layout.extent()
    }
    fn offset(&self) -> Point<Pixels> {
        self.layout.offset()
    }
    fn set_offset(&self, offset: Point<Pixels>) {
        self.layout.set_offset(offset);
    }
}

impl Document {
    pub(super) fn arrange(
        &mut self,
        frame: Size<Pixels>,
        factor: f32,
        anchor: Option<Point<Pixels>>,
    ) {
        let layout = Layout::new(&self.sizes, frame, factor);
        if let Some(previous) = &self.layout {
            layout.anchor(previous, anchor);
        }
        self.layout = Some(Rc::new(layout));
    }

    fn scale(&mut self, factor: f32, pointer: Option<Point<Pixels>>) {
        if let Some(layout) = &self.layout
            && !self.using_native()
        {
            let local = pointer.map(|p| p - self.viewport.bounds().origin);
            self.arrange(layout.frame, factor, local);
        }
    }

    pub(super) fn go(&self, index: usize, cx: &mut Context<Viewer>) {
        if let Some(layout) = &self.layout
            && !self.using_native()
        {
            layout.go(index);
            cx.notify();
        }
    }

    pub(in crate::preview) fn key(&mut self, key: crate::preview::pdf_key::PdfKey) -> bool {
        use crate::preview::pdf_key::PdfKey;
        let Some(layout) = self.layout.as_ref().filter(|_| !self.using_native()) else {
            return false;
        };
        let pos = layout.current();
        match key {
            PdfKey::Previous => layout.go(pos.next(-1).unwrap_or(0)),
            PdfKey::Next => layout.go(pos.next(1).unwrap_or(pos.index)),
            PdfKey::First => layout.go(0),
            PdfKey::Last => layout.go(pos.count - 1),
            PdfKey::Up => layout.pan(point(px(0.), px(40.))),
            PdfKey::Down => layout.pan(point(px(0.), px(-40.))),
            PdfKey::ZoomIn => self.scale(layout.factor * 1.25, None),
            PdfKey::ZoomOut => self.scale(layout.factor / 1.25, None),
            PdfKey::Fit => self.scale(1., None),
        }
        true
    }

    pub(super) fn surface(&self, viewer: &Viewer, cx: &Context<Viewer>) -> Div {
        let viewport = self.viewport.clone();
        let owner = cx.weak_entity();
        let measured = self.layout.as_ref().map(|layout| layout.frame);
        let area = div()
            .on_children_prepainted(move |_, window, _| {
                let frame = viewport.bounds().size;
                if Some(frame) != measured && frame.width > px(0.) && frame.height > px(0.) {
                    let owner = owner.clone();
                    window.on_next_frame(move |_, cx| {
                        let _ = owner.update(cx, |viewer, cx| {
                            if let Phase::Pdf(doc) = &viewer.phase
                                && !doc.sizes.is_empty()
                            {
                                cx.notify();
                            }
                        });
                    });
                }
            })
            .id("pdf-viewport")
            .aria_label(viewer.request.name.clone())
            .track_scroll(&self.viewport)
            .size_full()
            .relative()
            .overflow_hidden()
            .bg(cx.theme().foreground.opacity(0.06))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|viewer, event: &MouseDownEvent, window, cx| {
                    viewer.focus(window, cx);
                    let Phase::Pdf(doc) = &mut viewer.phase else {
                        return;
                    };
                    if event.click_count == 2
                        && let Some(layout) = &doc.layout
                    {
                        doc.scale(
                            if layout.factor > 1. { 1. } else { 2. },
                            Some(event.position),
                        );
                        cx.notify();
                    } else {
                        doc.drag = Some(event.position);
                    }
                }),
            )
            .on_mouse_move(cx.listener(|viewer, event: &MouseMoveEvent, _, cx| {
                let Phase::Pdf(doc) = &mut viewer.phase else {
                    return;
                };
                if !event.dragging() {
                    doc.drag = None;
                } else if let Some(start) = doc.drag.replace(event.position)
                    && let Some(layout) = &doc.layout
                {
                    layout.pan(event.position - start);
                    cx.notify();
                }
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|viewer, _, _, _| {
                    if let Phase::Pdf(doc) = &mut viewer.phase {
                        doc.drag = None;
                    }
                }),
            )
            .on_pinch(cx.listener(|viewer, event: &PinchEvent, _, cx| {
                if let Phase::Pdf(doc) = &mut viewer.phase
                    && let Some(layout) = &doc.layout
                {
                    doc.scale(layout.factor * (1. + event.delta), Some(event.position));
                    cx.stop_propagation();
                    cx.notify();
                }
            }))
            .on_scroll(cx.listener(|viewer, event: &ScrollEvent, _, cx| {
                let Phase::Pdf(doc) = &mut viewer.phase else {
                    return;
                };
                let Some(layout) = &doc.layout else {
                    return;
                };
                let delta = event.delta.pixel_delta(px(32.));
                if event.modifiers.secondary(cx) {
                    doc.scale(
                        layout.factor * (delta.y.as_f32() / 240.).exp(),
                        Some(event.position),
                    );
                } else {
                    layout.pan(delta);
                }
                cx.stop_propagation();
                cx.notify();
            }));
        let body = div().size_full().relative().overflow_hidden();
        let Some(layout) = &self.layout else {
            return body.child(area.child(viewer.status(None, cx)));
        };
        let area = area
            .when(layout.factor > 1., |area| {
                area.cursor(CursorStyle::OpenHand)
            })
            .children(
                layout
                    .visible()
                    .map(|(i, bounds)| self.sheet(i, bounds, cx)),
            );
        body.child(area)
            .child(Scrollbar::new(&Scroll {
                viewport: self.viewport.clone(),
                layout: layout.clone(),
            }))
            .child(Viewer::zoom_controls(
                layout.factor,
                MIN_ZOOM,
                MAX_ZOOM,
                |viewer, factor| {
                    if let Phase::Pdf(doc) = &mut viewer.phase {
                        doc.scale(factor, None);
                    }
                },
                cx,
            ))
    }

    fn sheet(
        &self,
        index: usize,
        bounds: Bounds<Pixels>,
        cx: &Context<Viewer>,
    ) -> impl IntoElement + use<> {
        let tile = column()
            .id(("pdf-page", index))
            .aria_label(format!("Page {}", index + 1))
            .absolute()
            .top(bounds.top())
            .left(bounds.left())
            .w(bounds.size.width)
            .h(bounds.size.height)
            .bg(white())
            .shadow_sm()
            .overflow_hidden()
            .justify_center()
            .items_center();
        match self.tiles.get(&index) {
            Some(Ok(image)) => tile.child(
                img(image.clone())
                    .size_full()
                    .object_fit(ObjectFit::Contain),
            ),
            Some(Err(message)) => tile
                .bg(cx.theme().background)
                .text_size(px(12.))
                .gap(px(6.))
                .child(message.clone())
                .child(
                    button(("pdf-retry", index), "Try Again", true, cx)
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .on_click(cx.listener(move |viewer, _, _, cx| {
                            if let Phase::Pdf(doc) = &mut viewer.phase
                                && matches!(doc.tiles.get(&index), Some(Err(_)))
                            {
                                doc.tiles.remove(&index);
                                cx.notify();
                            }
                        })),
                ),
            None => tile
                .text_color(black().opacity(0.55))
                .text_size(px(12.))
                .child(format!("Loading page {}…", index + 1)),
        }
    }
}
