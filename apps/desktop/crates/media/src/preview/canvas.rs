use super::*;
use crate::widgets::tool;
use desktop_ui::row;
use gpui_component::ActiveTheme;

impl Viewer {
    pub(super) fn picture(&self, image: Arc<RenderImage>, cx: &Context<Self>) -> AnyElement {
        let size = image.size(0).map(|edge| px(edge.0 as f32));
        let zoom = &self.zoom;
        let measured = zoom.measured;
        let viewport = zoom.viewport.clone();
        let owner = cx.weak_entity();
        let edge = relative((1. - zoom.factor) / 2.);
        let content = img(image)
            .id("image")
            .absolute()
            .left(edge)
            .top(edge)
            .ml(zoom.offset.x)
            .mt(zoom.offset.y)
            .size(relative(zoom.factor))
            .object_fit(ObjectFit::Contain);
        div()
            .on_children_prepainted(move |_, window, _| {
                let frame = viewport.bounds().size;
                if frame != measured && frame.width > px(0.) && frame.height > px(0.) {
                    let owner = owner.clone();
                    window.on_next_frame(move |_, cx| {
                        let _ = owner.update(cx, |this, cx| {
                            this.zoom.resize(size, frame);
                            cx.notify();
                        });
                    });
                }
            })
            .id("image-viewport")
            .size_full()
            .relative()
            .overflow_hidden()
            .track_scroll(&zoom.viewport)
            .aria_label(self.request.name.clone())
            .when(zoom.factor > 1., |view| view.cursor(CursorStyle::OpenHand))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, event: &MouseDownEvent, window, cx| {
                    this.focus(window, cx);
                    if event.click_count == 2 {
                        this.zoom.toggle(size, event.position);
                        cx.notify();
                    } else {
                        this.zoom.drag = Some(event.position);
                    }
                }),
            )
            .on_mouse_move(cx.listener(move |this, event: &MouseMoveEvent, _, cx| {
                if !event.dragging() {
                    this.zoom.drag = None;
                } else if let Some(start) = this.zoom.drag.replace(event.position)
                    && this.zoom.factor > 1.
                {
                    this.zoom.pan(size, event.position - start);
                    cx.notify();
                }
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, _, _, _| this.zoom.drag = None),
            )
            .on_pinch(cx.listener(move |this, event: &PinchEvent, _, cx| {
                this.zoom.scale(
                    size,
                    this.zoom.factor * (1. + event.delta),
                    Some(event.position),
                );
                cx.stop_propagation();
                cx.notify();
            }))
            .on_scroll(cx.listener(move |this, event: &ScrollEvent, _, cx| {
                let delta = event.delta.pixel_delta(px(24.));
                if event.modifiers.secondary(cx) {
                    let factor = this.zoom.factor * (delta.y.as_f32() / 240.).exp();
                    this.zoom.scale(size, factor, Some(event.position));
                } else if this.zoom.factor > 1. {
                    this.zoom.pan(size, delta);
                } else {
                    return;
                }
                cx.stop_propagation();
                cx.notify();
            }))
            .child(content)
            .child(self.controls(size, cx))
            .into_any_element()
    }

    pub(super) fn scale_key(
        &mut self,
        event: &KeyDownEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(key) = pdf_key::PdfKey::from_key(&event.keystroke, cx.platform_info().is_mac())
            && match &mut self.phase {
                #[cfg(target_os = "macos")]
                Phase::Native(view) => view.pdf_key(key),
                #[cfg(not(target_os = "macos"))]
                Phase::Pdf(doc) => doc.key(key),
                _ => false,
            }
        {
            cx.stop_propagation();
            cx.notify();
            return;
        }
        let Phase::Picture(image) = &self.phase else {
            return;
        };
        if !event.keystroke.modifiers.secondary(cx) {
            return;
        }
        let factor = match event.keystroke.key.as_str() {
            "+" | "=" => self.zoom.factor * 1.25,
            "-" => self.zoom.factor / 1.25,
            "0" => 1.,
            _ => return,
        };
        let size = image.size(0).map(|edge| px(edge.0 as f32));
        self.zoom.scale(size, factor, None);
        cx.stop_propagation();
        cx.notify();
    }

    fn controls(&self, size: Size<Pixels>, cx: &Context<Self>) -> Div {
        Self::zoom_controls(
            self.zoom.factor,
            1.,
            self.zoom.max_factor(size),
            move |viewer, factor| viewer.zoom.scale(size, factor, None),
            cx,
        )
    }

    pub(super) fn zoom_controls(
        factor: f32,
        min: f32,
        max: f32,
        apply: impl Fn(&mut Self, f32) + Copy + 'static,
        cx: &Context<Self>,
    ) -> Div {
        row()
            .absolute()
            .bottom(px(12.))
            .right(px(12.))
            .p(px(2.))
            .rounded(px(8.))
            .bg(cx.theme().background.opacity(0.94))
            .border_1()
            .border_color(cx.theme().border)
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(
                tool("minus", I::ZoomOut, "Zoom out", cx)
                    .when(factor <= min, |button| button.opacity(0.45))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        apply(this, factor / 1.25);
                        cx.notify();
                    })),
            )
            .child(
                button("fit", format!("{:.0}%", factor * 100.), false, cx).on_click(cx.listener(
                    move |this, _, _, cx| {
                        apply(this, 1.);
                        cx.notify();
                    },
                )),
            )
            .child(
                tool("plus", I::ZoomIn, "Zoom in", cx)
                    .when(factor >= max, |button| button.opacity(0.45))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        apply(this, factor * 1.25);
                        cx.notify();
                    })),
            )
    }
}
