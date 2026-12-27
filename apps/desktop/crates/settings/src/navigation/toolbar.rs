use super::{CONTENT_INSET, header};
use crate::SettingsPane;
use desktop_ui::{
    ActionButton, choices::search_field, material, row, system_icon, titlebar_control,
};
use gpui::{Context, Div, FontWeight, Pixels, div, prelude::*, px};
use gpui_component::{Disableable, IconName, button::ButtonVariants};

const BUTTON_SIZE: Pixels = px(36.);
const DIVIDER_WIDTH: Pixels = px(1.);
const SEARCH_WIDTH: Pixels = px(200.);

impl SettingsPane {
    pub(super) fn toolbar(&self, cx: &Context<Self>) -> Div {
        let dialog = self.has_dialog();
        toolbar()
            .when(dialog, |bar| bar.pl(CONTENT_INSET))
            .when(!dialog, |bar| bar.child(self.history_group(cx)))
            .child(title(self.toolbar_title()))
            .child(self.toolbar_actions(dialog, cx))
    }

    fn toolbar_actions(&self, dialog: bool, cx: &Context<Self>) -> Div {
        let native_close = cfg!(target_os = "macos") && !dialog;
        let local_page = matches!(self.current_tab(), super::General | super::Shortcuts);
        let search = !dialog && self.current_tab() == super::Shortcuts;
        let refresh = !dialog && !self.machine_page.active() && !(native_close && local_page);
        let close = if dialog { "Cancel" } else { "Close" };
        row()
            .flex_none()
            .gap(px(4.))
            .map(titlebar_control)
            .when(search, |actions| {
                actions.child(
                    search_field(&self.search, "Search shortcuts", cx)
                        .w(SEARCH_WIDTH)
                        .bordered(true)
                        .focus_bordered(true),
                )
            })
            .when(refresh, |actions| {
                actions.child(
                    ActionButton::new("reload", cx.listener(|pane, _, _, cx| pane.refresh(cx)))
                        .ghost()
                        .icon(IconName::RefreshCw)
                        .accessibility_label("Refresh")
                        .tooltip("Refresh")
                        .loading(self.loading.is_some() || self.saving),
                )
            })
            .when(!native_close, |actions| {
                actions.child(
                    ActionButton::new("close", cx.listener(|pane, _, _, cx| pane.dismiss(cx)))
                        .ghost()
                        .icon(IconName::Close)
                        .accessibility_label(close)
                        .tooltip(close)
                        .disabled(self.saving()),
                )
            })
    }

    fn toolbar_title(&self) -> &str {
        if self.confirmation.is_some() {
            return "Confirm";
        }
        if let Some(form) = &self.form {
            return &form.title;
        }
        self.screen
            .as_ref()
            .and_then(|screen| screen.title())
            .unwrap_or_else(|| self.history.current.title())
    }

    fn history_group(&self, cx: &Context<Self>) -> Div {
        let (back, forward) = self.history_buttons();
        let back =
            ActionButton::new("back", cx.listener(|pane, _, _, cx| pane.back(cx))).disabled(!back);
        let forward = ActionButton::new("forward", cx.listener(|pane, _, _, cx| pane.forward(cx)))
            .disabled(!forward);
        let rim = material::toolbar_rim(cx);

        material::toolbar_surface(capsule(), None, cx)
            .children(arrows(back, forward))
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .rounded_full()
                    .border(px(0.5))
                    .border_color(rim),
            )
            .child(
                div()
                    .absolute()
                    .left(BUTTON_SIZE)
                    .top(BUTTON_SIZE * 0.25)
                    .w(DIVIDER_WIDTH)
                    .h(BUTTON_SIZE * 0.5)
                    .bg(rim),
            )
    }
}

fn toolbar() -> Div {
    header().px(px(8.)).gap(px(11.))
}

fn title(text: &str) -> Div {
    div()
        .flex_1()
        .min_w_0()
        .truncate()
        .font_weight(FontWeight::SEMIBOLD)
        .text_size(px(15.))
        .line_height(px(18.))
        .child(text.to_owned())
}

fn capsule() -> Div {
    row()
        .map(titlebar_control)
        .relative()
        .flex_none()
        .rounded_full()
}

fn arrows(back: ActionButton, forward: ActionButton) -> [ActionButton; 2] {
    [
        arrow(back, "Back", "chevron.left", IconName::ChevronLeft)
            .w(BUTTON_SIZE)
            .rounded_l_full()
            .rounded_r_none(),
        arrow(forward, "Forward", "chevron.right", IconName::ChevronRight)
            .w(BUTTON_SIZE + DIVIDER_WIDTH)
            .pl(DIVIDER_WIDTH)
            .rounded_l_none()
            .rounded_r_full(),
    ]
}

fn arrow(
    button: ActionButton,
    label: &'static str,
    symbol: &'static str,
    fallback: IconName,
) -> ActionButton {
    button
        .ghost()
        .flex_none()
        .h(BUTTON_SIZE)
        .p_0()
        .accessibility_label(label)
        .tooltip(label)
        .child(
            system_icon(symbol, fallback, 20)
                .points(15)
                .natural_size()
                .weight(FontWeight::MEDIUM),
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::navigation::{SIDEBAR_WIDTH, geometry_tests::fixed};
    use gpui::{AlignItems, Bounds, point, size};

    #[test]
    fn history_buttons_share_an_edge_and_center_on_the_window_controls() {
        let mut bar = toolbar();
        let toolbar = bar.style();
        assert_eq!(toolbar.align_items, Some(AlignItems::Center));
        let height = fixed(toolbar.size.height);
        let mut capsule = capsule();
        let group = capsule.style();
        let inset = fixed(group.border_widths.left) + fixed(group.padding.left);
        let mut x = SIDEBAR_WIDTH + fixed(toolbar.padding.left) + inset;
        let back = ActionButton::new("back", |_, _, _| {}).disabled(true);
        let forward = ActionButton::new("forward", |_, _, _| {});
        let frames = arrows(back, forward).map(|mut button| {
            let style = button.style();
            let width = fixed(style.size.width);
            let h = fixed(style.size.height);
            let frame = Bounds::new(point(x, (height - h) / 2.), size(width, h));
            x += width + fixed(group.gap.width);
            frame
        });

        let target =
            |x: f32, width: f32| Bounds::new(point(px(x), px(8.)), size(px(width), px(36.)));
        assert_eq!(frames, [target(193., 36.), target(229., 37.)]);
        assert_eq!(
            title("General").style().text.font_weight,
            Some(FontWeight::SEMIBOLD)
        );
    }
}
