use crate::picker::Palette;
use desktop_ui::column;
use gpui::{
    AnyView, App, Context, Div, Entity, IntoElement, MouseButton, Styled, Subscription, Window,
    div, prelude::*, px, rgba,
};
use gpui_component::{ActiveTheme, FocusTrapElement};

pub struct Overlay(Surface);

enum Surface {
    Dialog {
        view: AnyView,
        width: f32,
        height: f32,
        files: Option<Box<crate::desk::FileSource>>,
    },
    Palette {
        picker: Entity<Palette>,
        _observer: Subscription,
    },
}

impl Overlay {
    pub fn new(view: impl Into<AnyView>, width: f32, height: f32) -> Self {
        Self(Surface::Dialog {
            view: view.into(),
            width,
            height,
            files: None,
        })
    }

    pub(crate) fn with_files(mut self, source: crate::desk::FileSource) -> Self {
        if let Surface::Dialog { files, .. } = &mut self.0 {
            *files = Some(Box::new(source));
        }
        self
    }

    pub(crate) fn files(&self) -> Option<&crate::desk::FileSource> {
        match &self.0 {
            Surface::Dialog { files, .. } => files.as_deref(),
            Surface::Palette { .. } => None,
        }
    }

    pub(crate) fn is<T: 'static>(&self) -> bool {
        matches!(&self.0, Surface::Dialog {view,..} if view.entity_type() == std::any::TypeId::of::<T>())
    }

    pub(crate) fn contains<T: 'static>(&self, entity: &Entity<T>) -> bool {
        matches!(&self.0, Surface::Dialog {view,..} if view.entity_id() == entity.entity_id())
    }

    pub(crate) fn palette<T: 'static>(picker: Entity<Palette>, cx: &mut Context<T>) -> Self {
        let mut height = picker.read(cx).height();
        let observer = cx.observe(&picker, move |_, picker, cx| {
            let next = picker.read(cx).height();
            if next != height {
                height = next;
                cx.notify();
            }
        });
        Self(Surface::Palette {
            picker,
            _observer: observer,
        })
    }

    pub(crate) fn palette_picker(&self) -> Option<&Entity<Palette>> {
        match &self.0 {
            Surface::Palette { picker, .. } => Some(picker),
            Surface::Dialog { .. } => None,
        }
    }

    pub fn render(
        &self,
        window: &mut Window,
        dismiss: impl Fn(&gpui::MouseDownEvent, &mut Window, &mut App) + 'static,
        cx: &mut App,
    ) -> impl IntoElement {
        let container = window.use_keyed_state("overlay-focus", cx, |_, cx| cx.focus_handle());
        match &self.0 {
            Surface::Palette { picker, .. } => column()
                .absolute()
                .inset_0()
                .items_center()
                .pt(px(crate::appearance::TITLEBAR_HEIGHT + 64.))
                .child(
                    panel(440., picker.read(cx).height(), cx)
                        .bg(cx.theme().background.opacity(0.97))
                        .child(picker.clone())
                        .child(
                            div()
                                .absolute()
                                .inset_0()
                                .rounded(px(18.))
                                .border_1()
                                .border_color(cx.theme().border),
                        ),
                ),
            Surface::Dialog {
                view,
                width,
                height,
                ..
            } => scrim()
                .child(
                    div()
                        .absolute()
                        .inset_0()
                        .on_mouse_down(MouseButton::Left, dismiss),
                )
                .child(
                    panel(*width, *height, cx)
                        .border_1()
                        .border_color(cx.theme().border)
                        .child(view.clone()),
                ),
        }
        .id("desktop-overlay")
        .role(gpui::Role::Dialog)
        .focus_trap("desktop-overlay", container.read(cx))
    }
}

fn panel(width: f32, height: f32, cx: &App) -> Div {
    column()
        .relative()
        .occlude()
        .w(px(width))
        .max_w_full()
        .h(px(height))
        .max_h_full()
        .overflow_hidden()
        .rounded(px(18.))
        .shadow_xl()
        .bg(cx.theme().background)
}

fn scrim() -> Div {
    div()
        .absolute()
        .inset_0()
        .occlude()
        .bg(rgba(0x0000002a))
        .flex()
        .items_center()
        .justify_center()
        .p(px(24.))
}
