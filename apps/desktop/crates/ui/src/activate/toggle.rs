use super::{Listener, accessible};
use gpui::{
    App, ElementId, IntoElement, ParentElement, RenderOnce, SharedString, Styled, Window, div,
    prelude::FluentBuilder, px,
};
use gpui_base::{LogicalStyledExt, Switch, spring};
use gpui_component::{ActiveTheme, Disableable, ThemeStyled};
use std::rc::Rc;

#[derive(IntoElement)]
pub struct Toggle {
    id: ElementId,
    label: SharedString,
    checked: bool,
    change: Option<Listener>,
}

impl Toggle {
    pub fn new(
        id: impl Into<ElementId>,
        label: impl Into<SharedString>,
        checked: bool,
        action: impl Fn(&bool, &mut Window, &mut App) + 'static,
    ) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            checked,
            change: Some(Rc::new(move |_, window, cx| action(&!checked, window, cx))),
        }
    }
}

impl Disableable for Toggle {
    fn disabled(mut self, disabled: bool) -> Self {
        if disabled {
            self.change = None;
        }
        self
    }
}

impl RenderOnce for Toggle {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let disabled = self.change.is_none();
        let focus = window
            .use_keyed_state(self.id.clone(), cx, |_, cx| cx.focus_handle())
            .read(cx)
            .clone();
        let show_focus = window.last_input_was_keyboard() && focus.is_focused(window);
        let travel = spring(
            (self.id.clone(), "thumb"),
            if self.checked { px(12.) } else { px(0.) },
            cx.theme()
                .motion_tokens()
                .spring_move
                .with_travel(!disabled),
            window,
            cx,
        );
        let theme = cx.theme();
        let background: gpui::Background = if self.checked {
            theme.tokens.primary
        } else {
            theme.tokens.switch
        }
        .into();
        let rounding = if theme.radius >= px(4.) {
            px(16.)
        } else {
            theme.radius
        };
        let track = div()
            .flex_row_dir(cx)
            .items_center()
            .w(px(28.))
            .h(px(16.))
            .flex_none()
            .rounded(rounding)
            .border_1()
            .border_color(theme.transparent)
            .p(px(1.))
            .bg(if disabled {
                background.opacity(0.5)
            } else {
                background
            })
            .when(show_focus, |track| track.focus_ring_style(window, cx))
            .child(
                div()
                    .size(px(12.))
                    .rounded(rounding)
                    .bg(theme.tokens.switch_thumb)
                    .inset_s(travel, cx),
            );
        let control = Switch::new(self.id)
            .accessibility_label(self.label)
            .track_focus(&focus)
            .checked(self.checked)
            .disabled(disabled)
            .child(track);
        let Some(change) = self.change else {
            return control;
        };
        accessible(control, change.clone()).on_change(move |_, event, window, cx| {
            change(event, window, cx);
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{Disableable, Toggle};

    #[test]
    fn disabled_switches_drop_both_activation_paths_until_rendered_again() {
        for checked in [true, false] {
            let toggle = || Toggle::new("notify", "Notify", checked, |_, _, _| unreachable!());
            assert!(toggle().disabled(false).change.is_some());
            assert!(toggle().disabled(true).disabled(false).change.is_none());
            assert_eq!(toggle().disabled(true).checked, checked);
        }
    }
}
