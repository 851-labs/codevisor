use crate::{BrowserPane, Phase, location};
use desktop_core::WorkspaceLink;
use desktop_ui::{icon, row};
use gpui::{Context, MouseButton, Role, Window, div, prelude::*, px};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;

impl BrowserPane {
    fn workspace_link(&self) -> Option<WorkspaceLink> {
        if self.plugin.is_some()
            || self.covered
            || !self.visibility.visible()
            || !matches!(self.phase, Phase::Showing)
            || self.session.is_none()
        {
            return None;
        }
        WorkspaceLink::new(&self.client, self.page.shareable_address()?)
    }

    pub(super) fn link_handle(&self, cx: &Context<Self>) -> gpui::Stateful<gpui::Div> {
        let hover = cx.theme().foreground.opacity(0.08);
        row()
            .id("browser-page-link")
            .w(px(33.))
            .h(px(30.))
            .flex_none()
            .justify_center()
            .rounded_full()
            .when_some(self.workspace_link(), |d, link| {
                let label = location::display(&self.page.url);
                let hint = "Drag page link to a terminal on this machine";
                d.role(Role::Group)
                    .aria_label(hint)
                    .cursor_grab()
                    .text_color(cx.theme().muted_foreground)
                    .hover(|d| d.bg(hover))
                    .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
                    .on_drag(link, move |_, _, _, cx| cx.new(|_| Preview(label.clone())))
                    .tooltip(move |w, cx| Tooltip::new(hint).build(w, cx))
                    .child(icon(IconName::Link, 15.))
            })
    }
}

struct Preview(String);

impl Render for Preview {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        row()
            .gap_1()
            .px_2()
            .py_1()
            .max_w(px(240.))
            .rounded_md()
            .border_1()
            .border_color(cx.theme().border)
            .bg(cx.theme().popover)
            .text_color(cx.theme().popover_foreground)
            .text_sm()
            .shadow_md()
            .child(icon(IconName::Link, 14.))
            .child(div().min_w_0().truncate().child(self.0.clone()))
    }
}
