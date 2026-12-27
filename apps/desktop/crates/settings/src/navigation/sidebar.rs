use super::{SIDEBAR_WIDTH, SettingsTab, SettingsTab::*, header};
use crate::{FeatureFlags, SettingsPane};
use desktop_ui::{Activate, column, row};
use gpui::{Context, Div, FontWeight, Role, Stateful, div, prelude::*, px};
use gpui_component::{ActiveTheme, Theme};

impl SettingsPane {
    pub(super) fn sidebar(&self, cx: &Context<Self>) -> Div {
        let theme = cx.theme();
        let locked = self.busy();
        let voice = self.features(cx).is_some_and(FeatureFlags::voice);
        let selected = self.current_tab();
        let item = |tab| {
            option(tab, tab == selected, self.updates, theme).when(!locked, |item| {
                item.focusable()
                    .tab_index(0)
                    .focus_visible(|s| s.bg(theme.sidebar_accent))
                    .cursor_pointer()
                    .when(tab != selected, |item| {
                        item.hover(|s| s.bg(theme.muted_foreground.opacity(0.12)))
                    })
                    .on_activate(cx.listener(move |pane, _, _, cx| pane.show(tab, cx)))
            })
        };

        let groups = groups(voice)
            .into_iter()
            .map(|tabs| group().children(tabs.iter().copied().map(item)));
        panel(theme)
            .children(sidebar_header())
            .child(list().children(groups))
    }
}

fn groups(voice: bool) -> [&'static [SettingsTab]; 4] {
    [
        &[Account, Machines, Projects, Sandboxes],
        &[General, Updates, Notifications, Shortcuts],
        if voice {
            &[Harnesses, Plugins, Skills, Voice]
        } else {
            &[Harnesses, Plugins, Skills]
        },
        &[Developer],
    ]
}

fn panel(theme: &Theme) -> Div {
    column()
        .relative()
        .w(SIDEBAR_WIDTH)
        .flex_none()
        .h_full()
        .bg(theme.sidebar)
        .text_color(theme.sidebar_foreground)
        .child(
            div()
                .absolute()
                .top_0()
                .bottom_0()
                .right_0()
                .w(px(1.))
                .bg(theme.sidebar_border),
        )
}

fn sidebar_header() -> Option<Div> {
    cfg!(target_os = "macos").then(header)
}

fn list() -> Stateful<Div> {
    column()
        .id("settings-sidebar")
        .role(Role::ListBox)
        .aria_label("Settings")
        .w_full()
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .p(px(8.))
        .gap(px(14.))
}

fn group() -> Div {
    column().w_full().flex_none().gap(px(2.))
}

fn option(tab: SettingsTab, selected: bool, updates: usize, theme: &Theme) -> Stateful<Div> {
    let section = tab.section();
    let show_badge = tab == Updates && updates > 0;
    row()
        .id(section.title)
        .role(Role::ListBoxOption)
        .aria_label(section.title)
        .aria_selected(selected)
        .w_full()
        .h(px(32.))
        .flex_none()
        .rounded(px(8.5))
        .gap(px(8.))
        .px(px(8.))
        .text_size(px(13.))
        .line_height(px(16.))
        .font_weight(FontWeight::NORMAL)
        .when(selected, |item| {
            item.bg(theme.sidebar_accent)
                .text_color(theme.sidebar_accent_foreground)
        })
        .child(section.tile(theme.is_dark()))
        .child(div().flex_1().min_w_0().truncate().child(section.title))
        .when(show_badge, |item| item.child(badge(updates, theme)))
}

fn badge(count: usize, theme: &Theme) -> Div {
    div()
        .rounded_full()
        .bg(theme.muted)
        .text_size(px(11.))
        .line_height(px(14.))
        .px(px(6.))
        .py(px(1.))
        .child(count.to_string())
}

#[cfg(test)]
mod tests;
