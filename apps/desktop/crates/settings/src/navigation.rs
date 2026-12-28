mod local;
mod section;
mod sidebar;
mod toolbar;
mod window;
pub use local::LocalNavigation;
pub use window::WindowNavigation;

use super::*;
use gpui::{KeyDownEvent, Pixels, Stateful};

const CONTENT_INSET: Pixels = px(20.);
const SIDEBAR_WIDTH: Pixels = px(185.);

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
            Self::Tab(tab) => tab.section().title,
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
                "r" if !event.is_held => self.refresh(cx),
                "enter" => self.submit(cx),
                _ => return,
            }
        } else {
            return;
        }
        cx.stop_propagation();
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
                content_scroll(self.current_tab(), self.has_dialog())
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
                    .track_scroll(self.visible_scroll())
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
        let projects = ui.project_toolbar();
        layout.child(
            body.child(self.toolbar(&ui, projects.as_ref()))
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

fn header() -> Div {
    row()
        .w_full()
        .h(px(52.))
        .flex_none()
        .when(cfg!(target_os = "macos"), desktop_ui::titlebar)
}

fn content_scroll(tab: SettingsTab, dialog: bool) -> Stateful<Div> {
    let top = match (tab, dialog) {
        (General | Projects, false) => CONTENT_INSET,
        _ => px(6.),
    };
    column()
        .id("settings-content")
        .size_full()
        .overflow_y_scroll()
        .flex_1()
        .min_h_0()
        .px(CONTENT_INSET)
        .pt(top)
        .pb(CONTENT_INSET)
}

#[cfg(test)]
mod geometry_tests;
#[cfg(test)]
mod tests;
