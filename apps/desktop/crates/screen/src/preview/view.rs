use super::{
    ComputerPreview, ComputerPreviewEvent, Frame,
    layout::{Handle, Placement},
};
use crate::display::Rect;
use desktop_ui::{icon, row};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, menu::ContextMenuExt, tooltip::Tooltip};
use gpui_kit_assets::IconName as Icon;
use std::time::{Duration, Instant};

const RADIUS: f32 = 12.;

#[derive(Clone, Copy)]
struct Drag {
    owner: EntityId,
    frame: Rect,
    aspect: f32,
    handle: Handle,
}

impl Render for ComputerPreview {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(frame) = &self.frame else {
            return Empty.into_any_element();
        };
        let content = frame.picture.presented();
        let aspect = content.width / content.height;
        let bounds = self.placement.frame(aspect);
        let container = self.placement.container;
        let weak = cx.weak_entity();
        let layer = div()
            .relative()
            .size_full()
            .overflow_hidden()
            .on_drag_move(cx.listener(Self::drag))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::settle))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::settle))
            .when(
                bounds.size.width > px(0.) && bounds.size.height > px(0.),
                |layer| {
                    let card = self.card(frame, bounds, aspect, cx);
                    layer.child(self.placement.positioned(bounds, card))
                },
            );
        div()
            .absolute()
            .inset_0()
            .on_children_prepainted(move |children, window, _| {
                let Some(size) = children.first().map(|child| child.size) else {
                    return;
                };
                if container != size {
                    let weak = weak.clone();
                    window.on_next_frame(move |_, cx| {
                        let _ = weak.update(cx, |preview, cx| {
                            preview.placement.container = size;
                            cx.notify();
                        });
                    });
                }
            })
            .child(layer)
            .into_any_element()
    }
}

impl ComputerPreview {
    pub fn set_composer_height(&mut self, height: Pixels, cx: &mut Context<Self>) {
        if self.placement.composer_height != height {
            self.placement.composer_height = height;
            cx.notify();
        }
    }

    fn card(
        &self,
        frame: &Frame,
        bounds: Rect,
        aspect: f32,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let drag = Drag {
            owner: cx.entity_id(),
            frame: bounds,
            aspect,
            handle: Handle(0, 0),
        };
        let title = frame.title.clone();
        let target = drag
            .zone(cx)
            .inset_0()
            .cursor_grab()
            .tooltip(move |w, cx| Tooltip::new(title.clone()).build(w, cx))
            .child(frame.surface());
        div()
            .id("computer-use-preview")
            .role(Role::Group)
            .aria_label(format!(
                "Live view of {} controlled by the agent",
                frame.title
            ))
            .relative()
            .size_full()
            .rounded(px(RADIUS))
            .bg(black())
            .shadow(vec![
                BoxShadow::new(px(0.), px(4.), black().opacity(0.25)).blur_radius(px(12.)),
            ])
            .occlude()
            .overflow_hidden()
            .child(target)
            .children(drag.edges(cx))
            .on_hover(cx.listener(|preview, hover: &bool, _, cx| {
                preview.hovering = *hover;
                cx.notify();
            }))
            .when(self.hovering, |card| {
                card.child(self.controls(&frame.title, cx))
            })
            .context_menu(self.menu(cx))
            .occlude(true)
            .with_animation(
                "show-live-view",
                Animation::new(Duration::from_millis(300)).with_easing(ease_out_quint()),
                |card, t| card.opacity(t),
            )
    }

    fn controls(&self, title: &str, cx: &Context<Self>) -> impl IntoElement + use<> {
        let button = |help: &'static str| {
            let hover = cx.theme().popover;
            row()
                .id(help)
                .role(Role::Button)
                .justify_center()
                .rounded_full()
                .text_color(cx.theme().foreground)
                .bg(hover.opacity(0.88))
                .border_1()
                .border_color(white().opacity(0.2))
                .hover(move |button| button.bg(hover))
                .shadow_sm()
                .cursor_pointer()
                .tooltip(move |w, cx| Tooltip::new(help).build(w, cx))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        };
        let close = button("Close live view")
            .aria_label(format!("Close live view of {title}"))
            .absolute()
            .left(px(8.))
            .top(px(8.))
            .size(px(28.))
            .child(icon(Icon::X, 14.))
            .on_click(cx.listener(|preview, _, _, cx| {
                cx.stop_propagation();
                preview.dismiss(cx);
            }));
        row()
            .absolute()
            .inset_0()
            .justify_center()
            .when(self.can_open_desktop, |controls| {
                controls.child(
                    button("Open the desktop")
                        .aria_label("Open Desktop")
                        .gap(px(5.))
                        .px(px(14.))
                        .py(px(8.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_size(px(13.))
                        .child(icon(Icon::Maximize2, 14.))
                        .child("Open")
                        .on_click(cx.listener(|preview, _, _, cx| {
                            cx.stop_propagation();
                            if preview.ready() && preview.can_open_desktop {
                                cx.emit(ComputerPreviewEvent::OpenDesktop);
                            }
                        })),
                )
            })
            .child(close)
            .with_animation(
                "preview-controls",
                Animation::new(Duration::from_millis(150)).with_easing(ease_in_out),
                |row, t| row.opacity(t),
            )
    }

    fn drag(&mut self, event: &DragMoveEvent<Drag>, _: &mut Window, cx: &mut Context<Self>) {
        let drag = *event.drag(cx);
        if drag.owner == cx.entity_id() {
            self.placement.drag(
                drag.handle,
                drag.frame,
                drag.aspect,
                event.event.position,
                Instant::now(),
            );
            cx.notify();
        }
    }

    fn settle(&mut self, _: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        let previous = self.placement.position;
        if self.placement.finish_drag(Instant::now()) {
            self.position_changed(previous, cx);
        }
    }
}

impl Placement {
    fn positioned(&self, bounds: Rect, card: impl IntoElement) -> AnyElement {
        let start = self.position.corner.reveal(bounds);
        let playback = if self.dragging() {
            SpringPlayback::Completed
        } else {
            SpringPlayback::Running
        };
        let spring = |from: Pixels, to: Pixels| {
            SpringAnimation::new(SpringConfig::new(625., 40., 1.))
                .to(to)
                .from(from)
                .with_epsilon(0.25)
                .playback(playback)
        };
        let row = div()
            .absolute()
            .w_full()
            .child(card)
            .with_spring("pip-y", spring(start.top(), bounds.top()), |el, y| {
                el.top(y)
            })
            .with_spring(
                "pip-height",
                spring(start.size.height, bounds.size.height),
                |el, h| el.map_element(|row| row.h(h)),
            );
        div()
            .absolute()
            .h_full()
            .child(row)
            .with_spring("pip-x", spring(start.left(), bounds.left()), |el, x| {
                el.left(x)
            })
            .with_spring(
                "pip-width",
                spring(start.size.width, bounds.size.width),
                |el, w| el.map_element(|column| column.w(w)),
            )
            .into_any_element()
    }
}

impl Frame {
    fn surface(&self) -> impl IntoElement + use<> {
        let picture = self.picture.clone();
        canvas(
            |_, _, _| (),
            move |area, _, window, _| {
                let source = picture.presented();
                let scale = (area.size.width / source.width).max(area.size.height / source.height);
                let surface = Rect::centered_at(area.center(), source.map(|n| scale * n));
                let radius = px(RADIUS).min(area.size.width.min(area.size.height) * 0.25);
                for (image, stripe, _) in picture.tiles(surface, radius) {
                    let _ = window.paint_image(
                        area,
                        stripe,
                        Corners::all(radius),
                        image.clone(),
                        0,
                        false,
                    );
                }
            },
        )
        .size_full()
    }
}

impl Drag {
    fn zone(self, cx: &Context<ComputerPreview>) -> Stateful<Div> {
        let Handle(x, y) = self.handle;
        div()
            .id(format!("preview-drag-{x}-{y}"))
            .absolute()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|view, event: &MouseDownEvent, _, cx| {
                    view.placement.press = event.position;
                    cx.stop_propagation();
                }),
            )
            .on_drag(self, |_, _, _, cx| cx.new(|_| Empty))
    }

    fn edges(self, cx: &Context<ComputerPreview>) -> impl Iterator<Item = Stateful<Div>> {
        use CursorStyle::*;
        [
            (Handle(-1, 0), ResizeLeftRight),
            (Handle(1, 0), ResizeLeftRight),
            (Handle(0, -1), ResizeUpDown),
            (Handle(0, 1), ResizeUpDown),
            (Handle(-1, -1), ResizeUpLeftDownRight),
            (Handle(1, 1), ResizeUpLeftDownRight),
            (Handle(-1, 1), ResizeUpRightDownLeft),
            (Handle(1, -1), ResizeUpRightDownLeft),
        ]
        .into_iter()
        .map(move |(handle @ Handle(x, y), cursor)| {
            let length = px(if x != 0 && y != 0 { 14. } else { 6. });
            Self { handle, ..self }
                .zone(cx)
                .cursor(cursor)
                .when(x == 0, |zone| zone.left(px(14.)).right(px(14.)))
                .when(x != 0, |zone| zone.w(length))
                .when(x < 0, |zone| zone.left_0())
                .when(x > 0, |zone| zone.right_0())
                .when(y == 0, |zone| zone.top(px(14.)).bottom(px(14.)))
                .when(y != 0, |zone| zone.h(length))
                .when(y < 0, |zone| zone.top_0())
                .when(y > 0, |zone| zone.bottom_0())
        })
    }
}
