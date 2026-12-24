use super::{
    GAP, INPUT, INSET, MachinePicker, SEARCH, Target, keys,
    rows::{MACHINES, SANDBOXES},
};
use crate::controls::tool;
use desktop_ui::{column, icon, muted, row};
use gpui::{
    Context, Div, Focusable, MouseButton, Render, Role, Stateful, Window,
    accesskit::{Live, Node},
    div, list,
    prelude::*,
    px,
};
use gpui_component::{
    ActiveTheme, Sizable, input::Input, scroll::Scrollbar, spinner::Spinner, tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

impl Render for MachinePicker {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let announce = window.is_a11y_active() && self.focus_handle(cx).is_focused(window);
        keys::bindings(column(), cx)
            .id("machine-picker-content")
            .role(Role::Group)
            .aria_label("Machine")
            .when(announce, |view| {
                let message = self.announcement();
                view.a11y_synthetic_children(move |builder| {
                    let id = builder.synthetic_node_id("machine-picker-status");
                    let mut status = Node::new(Role::Status);
                    status.set_label(message);
                    status.set_live(Live::Polite);
                    status.set_live_atomic();
                    builder.push_child(id, status);
                })
            })
            .size_full()
            .min_w_0()
            .min_h_0()
            .p(px(INSET))
            .gap(px(GAP))
            .text_size(px(13.))
            .child(self.search_bar(cx))
            .child(self.list(cx))
            .child(self.footer(cx))
    }
}

impl MachinePicker {
    fn announcement(&self) -> String {
        let count = self.results.len();
        let summary = self.summary();
        match self.results.active {
            Some(Target::ManageMachines) => return format!("{summary}, {MACHINES}"),
            Some(Target::ManageSandboxes) => return format!("{summary}, {SANDBOXES}"),
            _ => {}
        }
        let Some(index) = self.results.active_index() else {
            return summary;
        };
        let Some(item) = self.results.item(index) else {
            return summary;
        };
        let mut message = format!("{}, {} of {count}", item.name, index + 1);
        if item.choice == self.current {
            message.push_str(", selected");
        }
        if item.rank.is_some() {
            message.push_str(", favorite");
        }
        if matches!(self.results.active, Some(Target::Star(_))) {
            return format!("{}, {message}", item.favorite_title());
        }
        format!("{message}, {}", item.help())
    }

    fn summary(&self) -> String {
        match self.results.len() {
            0 if self.results.loading => "Loading machines…".into(),
            0 => "No matching machines".into(),
            1 => "1 result".into(),
            count => format!("{count} results"),
        }
    }

    fn search_bar(&self, cx: &Context<Self>) -> Div {
        let search = Input::new(&self.search)
            .small()
            .h(px(INPUT))
            .accessibility_id("machine-search")
            .role(Role::SearchInput)
            .aria_label(SEARCH)
            .cleanable(true)
            .prefix(icon(IconName::Search, 14.).text_color(cx.theme().muted_foreground));
        row()
            .h(px(INPUT))
            .flex_none()
            .gap(px(GAP))
            .child(div().min_w_0().flex_1().child(search))
            .when(!self.results.warnings.is_empty(), |bar| {
                let warnings = self.results.warnings.clone();
                bar.child(
                    row()
                        .id("machine-warnings")
                        .role(Role::Alert)
                        .aria_label(warnings.clone())
                        .tooltip(move |w, cx| Tooltip::new(warnings.clone()).build(w, cx))
                        .child(icon(IconName::TriangleAlert, 15.).text_color(cx.theme().warning)),
                )
            })
            .child(self.refresh_control(cx))
    }

    fn refresh_control(&self, cx: &Context<Self>) -> Stateful<Div> {
        if self.results.loading {
            return row()
                .id("refreshing-machines")
                .role(Role::Status)
                .aria_label("Loading machines…")
                .size(px(26.))
                .justify_center()
                .child(Spinner::new().small());
        }
        let shortcut = if cx.platform_info().is_mac() {
            "⌘R"
        } else {
            "Ctrl+R"
        };
        tool(
            "refresh-machines",
            "Refresh Machines",
            IconName::RefreshCw,
            cx,
        )
        .aria_keyshortcuts(shortcut)
        .on_mouse_down(MouseButton::Left, |_, w, _| w.prevent_default())
        .on_click(cx.listener(|this, _, _, cx| this.request_refresh(cx)))
    }

    fn list(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let count = self.results.len();
        let list = list(
            self.scroll.clone(),
            cx.processor(|this, index, _, cx| this.item(index, cx).into_any_element()),
        )
        .size_full();
        let summary = self.summary();
        column()
            .id("machine-results")
            .role(Role::ListBox)
            .aria_label("Machines and sandboxes")
            .aria_value(summary.clone())
            .relative()
            .w_full()
            .flex_1()
            .min_h_0()
            .overflow_hidden()
            .justify_center()
            .when(count > 0, |view| {
                view.child(list).child(Scrollbar::vertical(&self.scroll))
            })
            .when(count == 0, |view| {
                view.child(muted(summary, cx).text_center())
            })
    }
}
