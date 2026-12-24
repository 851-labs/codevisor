use super::BrowserPreview;
use crate::pip::{Content, Floating, Handle, Placement, control};
use gpui::{
    Context, Div, Empty, IntoElement, MouseButton, ObjectFit, Render, Stateful, Window, div, img,
    prelude::*, px,
};
use gpui_component::{ActiveTheme, menu::ContextMenuExt, tooltip::Tooltip};
use gpui_kit_assets::IconName;

impl Floating for BrowserPreview {
    fn placement(&self) -> &Placement {
        &self.placement
    }

    fn placement_mut(&mut self) -> &mut Placement {
        &mut self.placement
    }

    fn content_size(&self) -> Content {
        let aspect = self.preview.frame.as_ref().map_or(1.6, |frame| {
            let size = frame.size(0);
            size.width.0 as f32 / size.height.0 as f32
        });
        Content::Preview(aspect)
    }
}

impl Render for BrowserPreview {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.is_visible() {
            return Empty.into_any_element();
        }
        self.update_dimension(window.scale_factor());
        let Some(frame) = &self.preview.frame else {
            return Empty.into_any_element();
        };
        let title = self.preview.title.clone();
        let surface = self
            .pip_handle(Handle::Move, cx)
            .absolute()
            .inset_0()
            .cursor_grab()
            .tooltip(move |window, cx| Tooltip::new(title.clone()).build(window, cx))
            .child(
                img(frame.clone())
                    .size_full()
                    .object_fit(ObjectFit::Contain),
            );
        let card = div()
            .id("browser-live-preview")
            .group("browser-live-preview")
            .role(gpui::Role::Group)
            .aria_label(format!(
                "Live view of {} controlled by the agent",
                self.preview.title
            ))
            .relative()
            .size_full()
            .overflow_hidden()
            .rounded(px(12.))
            .shadow_lg()
            .bg(gpui::black())
            .child(surface)
            .children(self.resize_handles(cx))
            .child(self.close_button(cx))
            .context_menu(self.menu(cx))
            .occlude(true);
        self.pip_overlay(div().child(card), cx).into_any_element()
    }
}

impl BrowserPreview {
    fn update_dimension(&mut self, scale: f32) {
        if self.placement.resizing() {
            return;
        }
        let size = self.placement.frame(self.content_size()).size;
        let pixels = size.width.max(size.height).as_f32() * scale;
        if pixels <= 0. {
            return;
        }
        let dimension = pixels.round().clamp(320., 1920.) as u16;
        if dimension.abs_diff(self.settings.dimension) >= 32 {
            self.settings.dimension = dimension;
            self.request.send_replace(self.settings);
        }
    }

    fn close_button(&self, cx: &Context<Self>) -> Stateful<Div> {
        control("Close live view", IconName::X, cx)
            .aria_label(format!("Close live view of {}", self.preview.title))
            .absolute()
            .top(px(8.))
            .left(px(8.))
            .size(px(28.))
            .bg(cx.theme().popover.opacity(0.9))
            .text_color(cx.theme().foreground)
            .shadow_sm()
            .invisible()
            .group_hover("browser-live-preview", |button| button.visible())
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(cx.listener(|view, _, _, cx| view.close(cx)))
    }

    fn resize_handles<'a>(
        &'a self,
        cx: &'a Context<Self>,
    ) -> impl Iterator<Item = Stateful<Div>> + 'a {
        use gpui::CursorStyle::*;
        [
            (-1, 0, ResizeLeftRight),
            (1, 0, ResizeLeftRight),
            (0, -1, ResizeUpDown),
            (0, 1, ResizeUpDown),
            (-1, -1, ResizeUpLeftDownRight),
            (1, 1, ResizeUpLeftDownRight),
            (-1, 1, ResizeUpRightDownLeft),
            (1, -1, ResizeUpRightDownLeft),
        ]
        .into_iter()
        .map(move |(x, y, cursor)| {
            let corner = px(14.);
            let length = if x != 0 && y != 0 { corner } else { px(6.) };
            self.pip_handle(Handle::Resize(x, y), cx)
                .absolute()
                .cursor(cursor)
                .when(x == 0, |zone| zone.left(corner).right(corner))
                .when(x < 0, |zone| zone.left_0().w(length))
                .when(x > 0, |zone| zone.right_0().w(length))
                .when(y == 0, |zone| zone.top(corner).bottom(corner))
                .when(y < 0, |zone| zone.top_0().h(length))
                .when(y > 0, |zone| zone.bottom_0().h(length))
        })
    }
}
