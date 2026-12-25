use super::{Markup, drawing::Mark};
use gpui::{prelude::*, *};
use tiny_skia::{PathSegment, Point as Pixel};

#[derive(Clone, Copy)]
struct Fit {
    bounds: Bounds<Pixels>,
    scale: f32,
}

impl Fit {
    fn new(viewport: Bounds<Pixels>, image: Size<Pixels>) -> Option<Self> {
        let scale = (viewport.size.width / image.width).min(viewport.size.height / image.height);
        if !scale.is_finite() || scale <= 0. {
            return None;
        }
        Some(Self {
            bounds: Bounds::centered_at(viewport.center(), image.map(|edge| edge * scale)),
            scale,
        })
    }

    fn pixel(self, position: Point<Pixels>) -> Pixel {
        let local = position - self.bounds.origin;
        Pixel::from_xy(
            local.x.clamp(px(0.), self.bounds.size.width).as_f32() / self.scale,
            local.y.clamp(px(0.), self.bounds.size.height).as_f32() / self.scale,
        )
    }

    fn draw(self, mark: &Mark, window: &mut Window) {
        let project =
            |p: Pixel| self.bounds.origin + point(px(p.x * self.scale), px(p.y * self.scale));
        let mut path = if mark.filled {
            PathBuilder::fill()
        } else {
            PathBuilder::default().with_style(PathStyle::Stroke(StrokeOptions {
                line_width: mark.width * self.scale,
                line_cap: LineCap::Round,
                line_join: LineJoin::Round,
                ..StrokeOptions::default()
            }))
        };
        for segment in mark.path.segments() {
            match segment {
                PathSegment::MoveTo(p) => path.move_to(project(p)),
                PathSegment::LineTo(p) => path.line_to(project(p)),
                PathSegment::QuadTo(a, p) => path.curve_to(project(p), project(a)),
                PathSegment::CubicTo(a, b, p) => {
                    path.cubic_bezier_to(project(p), project(a), project(b))
                }
                PathSegment::Close => path.close(),
            }
        }
        if let Ok(path) = path.build() {
            window.paint_path(path, rgb(mark.color));
        }
    }
}

impl Markup {
    fn fit(&self) -> Option<Fit> {
        Fit::new(
            self.viewport.bounds(),
            self.background
                .image()?
                .size(0)
                .map(|edge| px(edge.0 as f32)),
        )
    }

    fn end(&mut self, event: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.drawing.active()
            && let Some(fit) = self.fit()
        {
            self.drawing.end(fit.pixel(event.position));
            cx.notify();
        }
    }

    pub(super) fn canvas(
        &self,
        image: std::sync::Arc<RenderImage>,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let size = image.size(0).map(|edge| px(edge.0 as f32));
        let marks = self.drawing.marks.clone();
        let active = self.drawing.preview();
        div()
            .id("markup-canvas")
            .size_full()
            .aria_label("Draw on image")
            .track_scroll(&self.viewport)
            .cursor(CursorStyle::Crosshair)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, event: &MouseDownEvent, _, cx| {
                    if this.exporting.is_none()
                        && !this.model_busy()
                        && !this.moving()
                        && let Some(fit) = this.fit()
                        && fit.bounds.contains(&event.position)
                    {
                        this.drawing.begin(fit.pixel(event.position), fit.scale);
                        cx.stop_propagation();
                        cx.notify();
                    }
                }),
            )
            .on_mouse_move(cx.listener(|this, event: &MouseMoveEvent, _, cx| {
                if this.drawing.active()
                    && event.dragging()
                    && let Some(fit) = this.fit()
                {
                    this.drawing.extend(fit.pixel(event.position));
                    cx.notify();
                }
            }))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::end))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::end))
            .child(
                canvas(
                    |_, _, _| (),
                    move |bounds, _, window, _| {
                        let Some(fit) = Fit::new(bounds, size) else {
                            return;
                        };
                        let _ = window.paint_image(
                            fit.bounds,
                            fit.bounds,
                            Corners::default(),
                            image,
                            0,
                            false,
                        );
                        window.with_content_mask(
                            Some(ContentMask { bounds: fit.bounds }),
                            |window| {
                                for mark in marks.iter().chain(&active) {
                                    fit.draw(mark, window);
                                }
                            },
                        );
                    },
                )
                .size_full(),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::{Fit, Pixel};
    use gpui::{Bounds, point, px, size};

    #[test]
    fn drawing_uses_only_the_fitted_image_and_clamps_drags_at_its_edge() {
        let viewport = Bounds::new(point(px(10.), px(30.)), size(px(200.), px(200.)));
        let fit = Fit::new(viewport, size(px(800.), px(400.))).unwrap();
        assert_eq!(fit.bounds.origin, point(px(10.), px(80.)));
        assert_eq!(fit.pixel(viewport.center()), Pixel::from_xy(400., 200.));
        assert_eq!(
            fit.pixel(point(px(-4.), px(210.))),
            Pixel::from_xy(0., 400.)
        );
    }
}
