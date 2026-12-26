mod local;
mod window;
pub use local::LocalNavigation;
pub use window::WindowNavigation;

use super::*;
use desktop_ui::Activate;
use gpui::{FontWeight, KeyDownEvent, rgb};
use gpui_component::{IconName, button::Button};
use gpui_kit_assets::IconName as Glyph;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SettingsTab {
    Account,
    Machines,
    Projects,
    Sandboxes,
    #[default]
    General,
    Updates,
    Notifications,
    Shortcuts,
    Harnesses,
    Plugins,
    Skills,
    Voice,
    Developer,
}

use SettingsTab::*;

fn scroll_position(key: &str, current: f32, extent: f32, height: f32) -> Option<f32> {
    let step = (height - 32.).max(1.);
    let next = match key {
        "home" => 0.,
        "end" => -extent,
        "pageup" => current + step,
        "pagedown" => current - step,
        _ => return None,
    };
    Some(next.clamp(-extent.max(0.), 0.))
}

impl SettingsPane {
    fn visible_scroll(&self) -> &gpui::ScrollHandle {
        self.confirmation
            .as_ref()
            .map_or(&self.scroll, |dialog| &dialog.scroll)
    }

    pub fn current_tab(&self) -> SettingsTab {
        self.history.current.tab()
    }
}

impl SettingsTab {
    fn info(self) -> (&'static str, Glyph, u32) {
        match self {
            Account => ("Account", Glyph::CircleUser, 0x007aff),
            Machines => ("Machines", Glyph::Monitor, 0x5856d6),
            Projects => ("Projects", Glyph::Folder, 0x30b0c7),
            Sandboxes => ("Sandboxes", Glyph::Package, 0xff9500),
            General => ("General", Glyph::Settings, 0x8e8e93),
            Updates => ("Updates", Glyph::CircleArrowDown, 0x34c759),
            Notifications => ("Notifications", Glyph::Bell, 0xff3b30),
            Shortcuts => ("Shortcuts", Glyph::Keyboard, 0x8e8e93),
            Harnesses => ("Harnesses", Glyph::Brain, 0xff2d55),
            Plugins => ("Plugins", Glyph::Puzzle, 0xaf52de),
            Skills => ("Skills", Glyph::Book, 0xa2845e),
            Voice => ("Voice", Glyph::AudioLines, 0x30b0c7),
            Developer => ("Developer", Glyph::Hammer, 0x525252),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Page {
    Tab(SettingsTab),
    Project(String),
    Harness(String),
    HarnessAccounts(harnesses::AccountPage),
    Catalog,
    BlockedPublishers,
    Plugin(String),
    Native,
    PluginList(String, plugins::ListKind),
}

impl Default for Page {
    fn default() -> Self {
        Self::Tab(General)
    }
}

impl Page {
    fn tab(&self) -> SettingsTab {
        match self {
            Self::Tab(tab) => *tab,
            Self::Project(_) => Projects,
            Self::Harness(_) | Self::HarnessAccounts(_) => Harnesses,
            Self::Catalog
            | Self::BlockedPublishers
            | Self::Plugin(_)
            | Self::Native
            | Self::PluginList(..) => Plugins,
        }
    }

    fn title(&self) -> &str {
        match self {
            Self::Tab(tab) => tab.info().0,
            Self::Project(_) => "Project",
            Self::Harness(_) => "Harness",
            Self::HarnessAccounts(_) => "Accounts",
            Self::Catalog => "Browse Plugins",
            Self::BlockedPublishers => "Blocked Publishers",
            Self::Plugin(_) => "Plugin",
            Self::Native => "Import MCP Servers",
            Self::PluginList(_, kind) => kind.title(),
        }
    }
}

#[derive(Default)]
pub(super) struct History {
    pub current: Page,
    back: Vec<Page>,
    forward: Vec<Page>,
}

impl History {
    fn buttons(&self, busy: bool) -> (bool, bool) {
        (
            !busy && !self.back.is_empty(),
            !busy && !self.forward.is_empty(),
        )
    }

    pub fn visit(&mut self, page: Page) {
        if self.current == page {
            return;
        }
        self.back.push(std::mem::replace(&mut self.current, page));
        if self.back.len() > 50 {
            self.back.remove(0);
        }
        self.forward.clear();
    }

    fn travel(&mut self, backwards: bool) -> bool {
        let (from, to) = if backwards {
            (&mut self.back, &mut self.forward)
        } else {
            (&mut self.forward, &mut self.back)
        };
        let Some(page) = from.pop() else {
            return false;
        };
        to.push(std::mem::replace(&mut self.current, page));
        true
    }

    pub fn forget_current(&mut self) {
        self.back.retain(|page| page != &self.current);
        self.forward.clear();
        self.current = Page::Tab(self.current.tab());
        if self.back.last() == Some(&self.current) {
            self.back.pop();
        }
    }

    pub fn hide_voice(&mut self) {
        self.back.retain(|p| p != &Page::Tab(Voice));
        self.forward.retain(|p| p != &Page::Tab(Voice));
    }
}

impl SettingsPane {
    pub fn history_buttons(&self) -> (bool, bool) {
        self.history.buttons(self.busy())
    }

    pub fn back(&mut self, cx: &mut Context<Self>) {
        self.travel(true, cx);
    }

    pub fn forward(&mut self, cx: &mut Context<Self>) {
        self.travel(false, cx);
    }

    fn travel(&mut self, back: bool, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        if !self.features(cx).is_some_and(FeatureFlags::voice) {
            self.history.hide_voice();
        }
        if self.history.travel(back) {
            self.open_current(cx);
        }
    }

    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = &event.keystroke;
        if key.key == "escape" {
            self.dismiss(cx);
        } else if key.key == "enter"
            && !key.modifiers.modified()
            && !event.is_held
            && self.focus.is_focused(window)
            && self.form.is_some()
            && self.confirmation.is_none()
            && matches!(self.current_tab(), Harnesses | Plugins | Skills)
        {
            self.submit(cx);
        } else if !self.machine_page.active()
            && !key.modifiers.modified()
            && self.focus.is_focused(window)
            && let Some(y) = scroll_position(
                &key.key,
                self.visible_scroll().offset().y.into(),
                self.visible_scroll().max_offset().y.into(),
                self.visible_scroll().bounds().size.height.into(),
            )
        {
            self.visible_scroll().set_offset(gpui::point(px(0.), px(y)));
            cx.notify();
        } else if key.modifiers.secondary(cx) {
            match key.key.as_str() {
                "[" => self.back(cx),
                "]" => self.forward(cx),
                "enter" => self.submit(cx),
                _ => return,
            }
        } else {
            return;
        }
        cx.stop_propagation();
    }

    fn sidebar(&self, cx: &Context<Self>) -> impl IntoElement {
        let groups: &[&[SettingsTab]] = &[
            &[Account, Machines, Projects, Sandboxes],
            &[General, Updates, Notifications, Shortcuts],
            &[Harnesses, Plugins, Skills, Voice],
            &[Developer],
        ];
        let theme = cx.theme();
        let locked = self.busy();
        let voice = self.features(cx).is_some_and(FeatureFlags::voice);
        column()
            .id("settings-sidebar")
            .role(gpui::Role::ListBox)
            .aria_label("Settings")
            .w(px(205.))
            .flex_none()
            .h_full()
            .overflow_y_scroll()
            .p(px(8.))
            .gap(px(14.))
            .bg(theme.sidebar)
            .border_r_1()
            .border_color(theme.sidebar_border)
            .text_color(theme.sidebar_foreground)
            .children(groups.iter().map(|group| {
                column().gap(px(2.)).flex_none().children(
                    group
                        .iter()
                        .copied()
                        .filter(|tab| *tab != Voice || voice)
                        .map(|tab| {
                            let (title, glyph, color) = tab.info();
                            let selected = tab == self.history.current.tab();
                            row()
                                .id(title)
                                .role(gpui::Role::ListBoxOption)
                                .aria_label(title)
                                .aria_selected(selected)
                                .rounded(px(7.))
                                .gap(px(8.))
                                .px(px(8.))
                                .h(px(32.))
                                .flex_none()
                                .when(selected, |r| {
                                    r.bg(theme.sidebar_accent)
                                        .text_color(theme.sidebar_accent_foreground)
                                })
                                .when(!locked, |r| {
                                    r.focusable()
                                        .tab_index(0)
                                        .focus_visible(|s| s.bg(theme.sidebar_accent))
                                        .cursor_pointer()
                                        .hover(|s| s.bg(theme.sidebar_accent))
                                        .on_activate(
                                            cx.listener(move |pane, _, _, cx| pane.show(tab, cx)),
                                        )
                                })
                                .child(
                                    row()
                                        .justify_center()
                                        .size(px(20.))
                                        .rounded(px(5.))
                                        .bg(rgb(color))
                                        .child(icon(glyph, 13.).text_color(rgb(0xffffff))),
                                )
                                .child(title)
                                .when(tab == Updates && self.updates != 0, |r| {
                                    r.child(div().flex_1()).child(
                                        div()
                                            .rounded_full()
                                            .bg(theme.muted)
                                            .text_size(px(11.))
                                            .px(px(6.))
                                            .child(self.updates.to_string()),
                                    )
                                })
                        }),
                )
            }))
    }

    fn toolbar(&self, cx: &Context<Self>) -> Div {
        let locked = self.has_dialog();
        let close = if locked { "Cancel" } else { "Close" };
        let (back, forward) = self.history_buttons();
        let title = if self.confirmation.is_some() {
            "Confirm"
        } else if let Some(form) = &self.form {
            &form.title
        } else {
            self.screen
                .as_ref()
                .and_then(|s| s.title())
                .unwrap_or_else(|| self.history.current.title())
        };
        row()
            .gap(px(4.))
            .px(px(14.))
            .h(px(48.))
            .flex_none()
            .when(!locked, |bar| {
                bar.child(
                    Button::new("back")
                        .ghost()
                        .small()
                        .icon(IconName::ChevronLeft)
                        .accessibility_label("Back")
                        .tooltip("Back")
                        .disabled(!back)
                        .on_click(cx.listener(|pane, _, _, cx| pane.back(cx))),
                )
                .child(
                    Button::new("forward")
                        .ghost()
                        .small()
                        .icon(IconName::ChevronRight)
                        .accessibility_label("Forward")
                        .tooltip("Forward")
                        .disabled(!forward)
                        .on_click(cx.listener(|pane, _, _, cx| pane.forward(cx))),
                )
            })
            .child(
                div()
                    .ml(px(5.))
                    .truncate()
                    .flex_1()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_size(px(15.))
                    .child(title.to_owned()),
            )
            .when(!locked && !self.machine_page.active(), |bar| {
                bar.child(
                    Button::new("reload")
                        .ghost()
                        .small()
                        .icon(IconName::RefreshCw)
                        .accessibility_label("Refresh")
                        .tooltip("Refresh")
                        .loading(self.loading.is_some() || self.saving)
                        .on_click(cx.listener(|pane, _, _, cx| pane.refresh(cx))),
                )
            })
            .child(
                Button::new("close")
                    .ghost()
                    .small()
                    .icon(IconName::Close)
                    .accessibility_label(close)
                    .tooltip(close)
                    .disabled(self.saving())
                    .on_click(cx.listener(|pane, _, _, cx| pane.dismiss(cx))),
            )
    }

    fn content(&self, ui: &Ui) -> Div {
        let body = if let Some(confirm) = &self.confirmation {
            ui.confirmation(confirm)
        } else if let Some(form) = &self.form {
            form.body(ui)
        } else if let Some(screen) = &self.screen {
            screen.body(ui)
        } else if self.loading.is_some() || self.saving || self.machine_page.active() {
            ui.empty("Loading…")
        } else {
            ui.actions()
                .child(ui.button("retry", "Try Again", Action::new(SettingsPane::refresh)))
        };
        div()
            .relative()
            .flex_1()
            .min_h_0()
            .child(
                column()
                    .id("settings-content")
                    .when_some(self.confirmation.as_ref(), |content, confirm| {
                        content
                            .role(gpui::Role::AlertDialog)
                            .aria_label(confirm.title.clone())
                            .aria_description(confirm.detail.clone())
                    })
                    .when_some(
                        self.form.as_ref().filter(|_| self.confirmation.is_none()),
                        |content, form| {
                            content
                                .role(gpui::Role::Dialog)
                                .aria_label(form.title.clone())
                        },
                    )
                    .size_full()
                    .track_scroll(self.visible_scroll())
                    .overflow_y_scroll()
                    .flex_1()
                    .min_h_0()
                    .px(px(20.))
                    .pt(px(6.))
                    .pb(px(20.))
                    .child(body),
            )
            .child(gpui_component::scroll::Scrollbar::vertical(
                self.visible_scroll(),
            ))
    }

    pub(super) fn layout(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let theme = cx.theme();
        let layout = row()
            .id("settings")
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::key))
            .size_full()
            .overflow_hidden()
            .bg(theme.background)
            .text_color(theme.foreground)
            .text_size(px(13.))
            .line_height(px(18.))
            .child(self.sidebar(cx));
        let body = column().h_full().flex_1().min_w_0().min_h_0();
        if let MachinePage::Mounted { view, .. } = &self.machine_page {
            return layout.child(body.overflow_hidden().child(view.clone()));
        }
        let ui = Ui::new(self, cx);
        layout.child(
            body.child(self.toolbar(cx))
                .when_some(self.error.as_ref(), |col, error| {
                    col.child(
                        div()
                            .id("settings-error")
                            .role(gpui::Role::Alert)
                            .aria_label(error.clone())
                            .mx(px(18.))
                            .py(px(6.))
                            .text_color(theme.danger)
                            .child(error.clone()),
                    )
                })
                .when_some(self.message.as_ref(), |col, message| {
                    col.child(
                        ui.note(message.clone())
                            .id("settings-status")
                            .role(gpui::Role::Status)
                            .aria_label(message.clone())
                            .mx(px(18.)),
                    )
                })
                .child(self.content(&ui))
                .when(self.confirmation.is_none(), |col| {
                    col.when_some(self.form.as_ref(), |col, form| col.child(form.footer(&ui)))
                }),
        )
    }
}

#[cfg(test)]
mod tests;
