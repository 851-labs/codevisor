use super::*;
use crate::widgets::tool;
use desktop_ui::row;
use gpui_component::ActiveTheme;
use std::time::Instant;

#[derive(Clone, Copy)]
enum ImageZoom {
    In,
    Out,
    Fit,
}

impl ImageZoom {
    fn factor(self, current: f32) -> f32 {
        match self {
            Self::In => current * 1.25,
            Self::Out => current / 1.25,
            Self::Fit => 1.,
        }
    }
}

fn animation_time(cx: &App) -> Option<Instant> {
    (!cx.reduce_motion()).then(|| cx.background_executor().now())
}

impl Viewer {
    pub fn in_lightbox(mut self) -> Self {
        self.zoom.lightbox = true;
        self
    }

    pub(super) fn picture(
        &mut self,
        image: Arc<RenderImage>,
        scale: f32,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let size = image.size(0).map(|edge| px(edge.0 as f32));
        let image = self.display_image(image, scale, cx);
        let zoom = &self.zoom;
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
        self.image_viewport(size, cx)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, event: &MouseDownEvent, window, cx| {
                    this.focus(window, cx);
                    if event.click_count == 2 {
                        this.zoom.toggle(size, event.position, animation_time(cx));
                        cx.notify();
                    } else {
                        this.zoom.begin_drag(event.position);
                    }
                }),
            )
            .on_mouse_move(cx.listener(move |this, event: &MouseMoveEvent, _, cx| {
                if !event.dragging() {
                    this.zoom.end_drag();
                } else if this.zoom.drag_to(size, event.position) {
                    cx.notify();
                }
            }))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::end_image_drag))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::end_image_drag))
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
            .when_else(
                zoom.lightbox || self.request.kind == Kind::Image,
                |view| self.accessible_image(view, size, cx),
                |view| view.child(self.controls(size, cx)),
            )
            .into_any_element()
    }

    fn end_image_drag(&mut self, _: &MouseUpEvent, _: &mut Window, _: &mut Context<Self>) {
        self.zoom.end_drag();
    }

    fn image_viewport(&self, size: Size<Pixels>, cx: &Context<Self>) -> Stateful<Div> {
        let measured = self.zoom.measured;
        let animating = self.zoom.animating();
        let viewport = self.zoom.viewport.clone();
        let owner = cx.weak_entity();
        div()
            .on_children_prepainted(move |_, window, _| {
                let frame = viewport.bounds().size;
                if frame.width <= px(0.)
                    || frame.height <= px(0.)
                    || (frame == measured && !animating)
                {
                    return;
                }
                let owner = owner.clone();
                window.on_next_frame(move |_, cx| {
                    let _ = owner.update(cx, |this, cx| {
                        if frame != this.zoom.measured {
                            this.zoom.resize(size, frame);
                        } else if !this.zoom.advance(size, animation_time(cx)) {
                            return;
                        }
                        cx.notify();
                    });
                });
            })
            .id("image-viewport")
            .size_full()
            .relative()
            .overflow_hidden()
            .track_scroll(&self.zoom.viewport)
            .aria_label(self.request.name.clone())
            .when(self.zoom.factor > 1., |view| {
                view.cursor(CursorStyle::OpenHand)
            })
    }

    fn accessible_image(
        &self,
        view: Stateful<Div>,
        size: Size<Pixels>,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        let shortcuts = if cx.platform_info().is_mac() {
            "Meta+= Meta+- Meta+0"
        } else {
            "Control+= Control+- Control+0"
        };
        let mut view = view
            .role(Role::Image)
            .aria_description("Increase or decrease to zoom. Activate to fit the image.")
            .aria_keyshortcuts(shortcuts)
            .aria_value(format!("Zoom {:.0}%", self.zoom.factor * 100.));
        for (action, command) in [
            (AccessibleAction::Increment, ImageZoom::In),
            (AccessibleAction::Decrement, ImageZoom::Out),
            (AccessibleAction::Click, ImageZoom::Fit),
        ] {
            let owner = cx.weak_entity();
            view = view.on_a11y_action(action, move |_, _, cx| {
                let _ = owner.update(cx, |this, cx| {
                    this.zoom
                        .scale(size, command.factor(this.zoom.factor), None);
                    cx.notify();
                });
            });
        }
        view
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
        let Phase::Picture { image, .. } = &self.phase else {
            return;
        };
        if !event.keystroke.modifiers.secondary(cx) {
            return;
        }
        let command = match event.keystroke.key.as_str() {
            "+" | "=" => ImageZoom::In,
            "-" => ImageZoom::Out,
            "0" => ImageZoom::Fit,
            _ => return,
        };
        let size = image.size(0).map(|edge| px(edge.0 as f32));
        self.zoom
            .scale(size, command.factor(self.zoom.factor), None);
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
