use crate::picker::Palette;
pub(crate) use desktop_ui::alert;
use desktop_ui::column;
use gpui::{
    AnyView, App, BoxShadow, Context, Div, Entity, IntoElement, MouseButton, Styled, Subscription,
    Window, div, prelude::*, px,
};
use gpui_component::{ActiveTheme, FocusTrapElement};

pub struct Overlay(Surface);

enum Surface {
    Dialog {
        view: AnyView,
        width: f32,
        height: f32,
        files: Option<Box<crate::desk::FileSource>>,
        alert: bool,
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
            alert: false,
        })
    }

    pub(crate) fn alert(view: impl Into<AnyView>, height: f32) -> Self {
        Self(Surface::Dialog {
            view: view.into(),
            width: alert::WIDTH,
            height,
            files: None,
            alert: true,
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

    #[cfg(all(
        debug_assertions,
        feature = "ui-frames",
        any(target_os = "macos", target_os = "linux")
    ))]
    pub(crate) fn dialog<T: 'static>(&self) -> Option<Entity<T>> {
        match &self.0 {
            Surface::Dialog { view, .. } => view.clone().downcast().ok(),
            Surface::Palette { .. } => None,
        }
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
                .px(px(8.))
                .pb(px(8.))
                .child(
                    panel(440., picker.read(cx).height(), cx)
                        .bg(if cx.theme().is_dark() {
                            cx.theme().background.opacity(0.97)
                        } else {
                            gpui::rgb(0xfefefe).into()
                        })
                        .shadow(vec![
                            BoxShadow::new(px(0.), px(8.), gpui::black().opacity(0.1))
                                .blur_radius(px(24.)),
                            BoxShadow::new(
                                px(0.),
                                px(0.),
                                desktop_ui::material::label(cx).opacity(0.29),
                            )
                            .spread_radius(px(1.)),
                        ])
                        .child(picker.clone()),
                ),
            Surface::Dialog {
                view,
                width,
                height,
                alert,
                ..
            } => scrim(cx)
                .child(
                    div()
                        .absolute()
                        .inset_0()
                        .on_mouse_down(MouseButton::Left, dismiss),
                )
                .child(
                    panel(*width, *height, cx)
                        .map(|panel| {
                            if *alert {
                                alert::surface(panel, cx)
                            } else {
                                panel.border_1().border_color(cx.theme().border)
                            }
                        })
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

fn scrim(cx: &App) -> Div {
    div()
        .absolute()
        .inset_0()
        .occlude()
        .bg(cx.theme().overlay)
        .flex()
        .items_center()
        .justify_center()
        .p(px(24.))
}
