use super::{CONTENT_INSET, header};
use crate::{SettingsPane, Ui, projects::ProjectToolbar};
use desktop_ui::{
    ActionButton, choices::search_field, material, row, system_icon, titlebar_control,
};
use gpui::{Context, Div, FontWeight, Pixels, div, prelude::*, px};
use gpui_component::{Disableable, IconName, button::ButtonVariants};

const BUTTON_SIZE: Pixels = px(36.);
const DIVIDER_WIDTH: Pixels = px(1.);
const SEARCH_WIDTH: Pixels = px(200.);

impl SettingsPane {
    pub(super) fn toolbar(&self, ui: &Ui, projects: Option<&ProjectToolbar>) -> Div {
        let dialog = self.has_dialog();
        toolbar()
            .when(dialog, |bar| bar.pl(CONTENT_INSET))
            .when(!dialog, |bar| bar.child(self.history_group(ui.cx)))
            .child(title(self.toolbar_title()))
            .child(self.toolbar_actions(dialog, ui, projects))
    }

    fn toolbar_actions(&self, dialog: bool, ui: &Ui, projects: Option<&ProjectToolbar>) -> Div {
        let cx = ui.cx;
        let native_close = cfg!(target_os = "macos") && !dialog;
        let local_page = matches!(self.current_tab(), super::General | super::Shortcuts);
        let search = if !dialog && self.current_tab() == super::Shortcuts {
            Some("Search shortcuts")
        } else if projects.is_some_and(|bar| bar.show_search(ui)) {
            Some("Search projects")
        } else {
            None
        };
        let refresh = !dialog && !self.machine_page.active() && !(native_close && local_page);
        let close = if dialog { "Cancel" } else { "Close" };
        row()
            .flex_none()
            .gap(px(4.))
            .map(titlebar_control)
            .when_some(search, |actions, label| {
                actions.child(
                    search_field(&self.search, label, cx)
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
            .when_some(projects, |actions, bar| actions.child(add_project(bar, cx)))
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
            .child(outline(cx))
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

fn add_project(bar: &ProjectToolbar, cx: &Context<SettingsPane>) -> Div {
    let add = bar.add();
    let button = ActionButton::new(
        "add-project",
        cx.listener(move |pane, _, _, cx| add.invoke(pane, cx)),
    )
    .disabled(bar.disabled);
    material::toolbar_surface(capsule(), None, cx)
        .child(plus(button))
        .child(outline(cx))
}

fn plus(button: ActionButton) -> ActionButton {
    symbol_button(button, "Add Project…", "plus", IconName::Plus)
        .w(BUTTON_SIZE)
        .rounded_full()
}

fn outline(cx: &Context<SettingsPane>) -> Div {
    div()
        .absolute()
        .inset_0()
        .rounded_full()
        .border(px(0.5))
        .border_color(material::toolbar_rim(cx))
}

fn toolbar() -> Div {
    header().px(px(8.)).gap(px(12.))
}

fn title(text: &str) -> Div {
    div()
        .flex_1()
        .min_w_0()
        .truncate()
        .font_weight(FontWeight::SEMIBOLD)
        .text_size(px(15.))
        .line_height(px(18.))
        .pb(px(2.))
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
        symbol_button(back, "Back", "chevron.left", IconName::ChevronLeft)
            .w(BUTTON_SIZE)
            .rounded_l_full()
            .rounded_r_none(),
        symbol_button(forward, "Forward", "chevron.right", IconName::ChevronRight)
            .w(BUTTON_SIZE + DIVIDER_WIDTH)
            .pl(DIVIDER_WIDTH)
            .rounded_l_none()
            .rounded_r_full(),
    ]
}

fn symbol_button(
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
        assert_eq!(x + fixed(toolbar.gap.width), px(278.));
        assert_eq!(fixed(title("Projects").style().padding.bottom), px(2.));
        assert_eq!(
            title("General").style().text.font_weight,
            Some(FontWeight::SEMIBOLD)
        );
    }

    #[test]
    fn add_project_is_a_trailing_square_centered_in_the_toolbar() {
        let mut bar = toolbar();
        let toolbar = bar.style();
        let mut group = capsule();
        let group = group.style();
        let right = fixed(toolbar.padding.right)
            + fixed(group.padding.right)
            + fixed(group.border_widths.right);
        let mut add = plus(ActionButton::new("add-project", |_, _, _| {}));
        let button = add.style();
        let width = fixed(button.size.width);
        let height = fixed(button.size.height);
        let y = (fixed(toolbar.size.height) - height) / 2.;
        for (window, x) in [(900., 856.), (780., 736.)] {
            let frame = Bounds::new(point(px(window) - right - width, y), size(width, height));
            assert_eq!(
                frame,
                Bounds::new(point(px(x), px(8.)), size(px(36.), px(36.)))
            );
        }
    }
}
