use super::*;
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

impl SettingsPane {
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
    Providers(String, String),
    Catalog,
    Plugin(String),
    Native,
    PluginList(String, String),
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
            Self::Harness(_) | Self::Providers(..) => Harnesses,
            Self::Catalog | Self::Plugin(_) | Self::Native | Self::PluginList(..) => Plugins,
        }
    }

    fn title(&self) -> &str {
        match self {
            Self::Tab(tab) => tab.info().0,
            Self::Project(_) => "Project",
            Self::Harness(_) => "Harness",
            Self::Providers(..) => "Providers",
            Self::Catalog => "Browse Plugins",
            Self::Plugin(_) => "Plugin",
            Self::Native => "Import MCP Servers",
            Self::PluginList(_, title) => title,
        }
    }

    pub async fn load(
        &self,
        client: &Client,
        alpha: bool,
        cloud: Option<&CloudSession>,
    ) -> Result<Box<dyn Screen>> {
        match self {
            Self::Tab(General) => general::load(client).await,
            Self::Tab(Account) => account::load(client, cloud).await,
            Self::Tab(Developer) => general::developer(client).await,
            Self::Tab(Voice) => general::voice(client).await,
            Self::Tab(Notifications) => notifications::load().await,
            Self::Tab(Shortcuts) => Ok(Box::new(shortcuts::ShortcutsPage)),
            Self::Tab(Updates) => updates::load(client, alpha, false).await,
            Self::Tab(Skills) => skills::load(client).await,
            Self::Tab(Projects) => projects::load(client, None).await,
            Self::Project(id) => projects::load(client, Some(id)).await,
            Self::Tab(Harnesses) => harnesses::load(client, None).await,
            Self::Harness(id) => harnesses::load(client, Some(id)).await,
            Self::Providers(id, account) => harnesses::providers(client, id, account).await,
            Self::Tab(Plugins) => plugins::load(client, None).await,
            Self::Plugin(id) => plugins::load(client, Some(id)).await,
            Self::PluginList(id, title) => plugins::list(client, id, title).await,
            Self::Catalog => plugins::catalog(client).await,
            Self::Native => plugins::native(client).await,
            Self::Tab(Machines | Sandboxes) => unreachable!("handled by the shell"),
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
    fn travel(&mut self, back: bool, cx: &mut Context<Self>) {
        if self.saving || self.form.is_some() || self.confirmation.is_some() {
            return;
        }
        if self.history.travel(back) {
            self.open_current(cx);
        }
    }

    fn key(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let key = &event.keystroke;
        if key.key == "escape" {
            self.dismiss(cx);
        } else if key.modifiers.secondary(cx) {
            match key.key.as_str() {
                "[" => self.travel(true, cx),
                "]" => self.travel(false, cx),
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
        let locked = self.form.is_some() || self.confirmation.is_some() || self.saving;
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
                        .filter(|tab| *tab != Voice || self.voice_enabled())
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
                                        .on_click(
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
        let locked = self.form.is_some() || self.confirmation.is_some();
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
                        .tooltip("Back")
                        .disabled(self.saving || self.history.back.is_empty())
                        .on_click(cx.listener(|pane, _, _, cx| pane.travel(true, cx))),
                )
                .child(
                    Button::new("forward")
                        .ghost()
                        .small()
                        .icon(IconName::ChevronRight)
                        .tooltip("Forward")
                        .disabled(self.saving || self.history.forward.is_empty())
                        .on_click(cx.listener(|pane, _, _, cx| pane.travel(false, cx))),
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
            .when(!locked, |bar| {
                bar.child(
                    Button::new("reload")
                        .ghost()
                        .small()
                        .icon(IconName::RefreshCw)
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
                    .tooltip(if locked { "Cancel" } else { "Close" })
                    .disabled(self.saving)
                    .on_click(cx.listener(|pane, _, _, cx| pane.dismiss(cx))),
            )
    }

    pub(super) fn layout(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let ui = Ui::new(self, cx);
        let theme = cx.theme();
        let body = if let Some(confirm) = &self.confirmation {
            ui.confirmation(confirm)
        } else if let Some(form) = &self.form {
            form.body(&ui)
        } else if let Some(screen) = &self.screen {
            screen.body(&ui)
        } else if self.loading.is_some() {
            ui.empty("Loading…")
        } else {
            ui.actions()
                .child(ui.button("retry", "Try Again", Action::new(SettingsPane::refresh)))
        };
        row()
            .id("settings")
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::key))
            .size_full()
            .overflow_hidden()
            .bg(theme.background)
            .text_color(theme.foreground)
            .text_size(px(13.))
            .line_height(px(18.))
            .child(self.sidebar(cx))
            .child(
                column()
                    .h_full()
                    .flex_1()
                    .min_w_0()
                    .child(self.toolbar(cx))
                    .when_some(self.error.as_ref(), |col, error| {
                        col.child(
                            div()
                                .mx(px(18.))
                                .py(px(6.))
                                .text_color(theme.danger)
                                .child(error.clone()),
                        )
                    })
                    .when_some(self.message.as_ref(), |col, message| {
                        col.child(ui.note(message.clone()).mx(px(18.)))
                    })
                    .child(
                        div()
                            .relative()
                            .flex_1()
                            .min_h_0()
                            .child(
                                column()
                                    .id("settings-content")
                                    .size_full()
                                    .track_scroll(&self.scroll)
                                    .overflow_y_scroll()
                                    .flex_1()
                                    .min_h_0()
                                    .px(px(20.))
                                    .pt(px(6.))
                                    .pb(px(20.))
                                    .child(body),
                            )
                            .child(gpui_component::scroll::Scrollbar::vertical(&self.scroll)),
                    )
                    .when(self.confirmation.is_none(), |col| {
                        col.when_some(self.form.as_ref(), |col, form| col.child(form.footer(&ui)))
                    }),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn back_and_forward_follow_details_and_drop_deleted_items() {
        let mut history = History::default();
        history.visit(Page::Tab(Projects));
        history.visit(Page::Project("first".into()));
        assert!(history.travel(true));
        assert_eq!(history.current, Page::Tab(Projects));
        assert!(history.travel(false));
        history.forget_current();
        assert_eq!(history.current, Page::Tab(Projects));
        assert!(history.travel(true));
        assert_eq!(history.current, Page::Tab(General));
        history.visit(Page::Tab(Developer));
        assert!(!history.travel(false));
    }
}
