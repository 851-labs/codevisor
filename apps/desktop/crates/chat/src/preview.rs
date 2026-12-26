#[cfg(feature = "screen")]
mod computer;

use crate::ChatPane;
use desktop_browser::{BrowserPreview, BrowserPreviewEvent, PreviewTool};
use gpui::{AppContext, Context, Entity, EventEmitter, Window};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum ChatPreview {
    #[default]
    None,
    Browser,
    Computer,
    PluginApp,
}

impl EventEmitter<ChatPreview> for ChatPane {}

#[derive(Default)]
pub(crate) struct Previews {
    browser: Option<Entity<BrowserPreview>>,
    computer: bool,
    #[cfg(feature = "screen")]
    computer_view: Option<Entity<desktop_screen::ComputerPreview>>,
    last: Option<PreviewTool>,
    shown: ChatPreview,
    active: ChatPreview,
    pub(super) hidden_since: Option<std::time::Instant>,
    thread: bool,
    covered: bool,
    file_drag: bool,
}

impl Previews {
    fn obscured(&self, overlay: bool) -> bool {
        self.hidden_since.is_some() || self.thread || self.covered || self.file_drag || overlay
    }

    fn pause_browser(&self) -> bool {
        self.hidden_since.is_some()
            || self.thread
            || self.computer && self.last != Some(PreviewTool::Browser)
    }

    fn preferred(&self, browser: bool, app: bool) -> ChatPreview {
        let live = if browser && (!self.computer || self.last == Some(PreviewTool::Browser)) {
            ChatPreview::Browser
        } else if self.computer {
            ChatPreview::Computer
        } else {
            ChatPreview::None
        };
        if app && (live == ChatPreview::None || self.shown != ChatPreview::PluginApp) {
            ChatPreview::PluginApp
        } else {
            live
        }
    }

    fn present(&mut self, overlay: bool) -> Option<ChatPreview> {
        let active = if self.obscured(overlay) {
            ChatPreview::None
        } else {
            self.shown
        };
        if active == self.active {
            return None;
        }
        self.active = active;
        Some(active)
    }
}

impl ChatPane {
    pub(crate) fn drag_over_chat<T: 'static>(
        &mut self,
        event: &gpui::DragMoveEvent<T>,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let inside = event.bounds.contains(&event.event.position);
        if self.previews.file_drag != inside {
            self.previews.file_drag = inside;
            cx.notify();
        }
    }

    pub(crate) fn sync_thread(&mut self, open: bool, cx: &mut Context<Self>) {
        if self.previews.thread != open {
            self.previews.thread = open;
            #[cfg(feature = "screen")]
            self.update_computer_preview(cx);
            cx.emit(crate::ChatEvent::ThreadChanged);
            cx.notify();
        }
    }

    pub fn cover(&mut self, covered: bool, cx: &mut Context<Self>) {
        if self.previews.covered != covered {
            self.previews.covered = covered;
            self.cover_transcript(cx);
            cx.notify();
        }
    }

    pub fn set_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        if self.previews.hidden_since.is_some() == visible {
            if !visible {
                self.outbox.update(cx, |outbox, cx| outbox.fail_wake(cx));
            }
            self.previews.hidden_since = (!visible).then(std::time::Instant::now);
            if visible {
                self.resume_reads(cx);
            } else {
                self.pause_reads();
            }
            if visible
                && self.catalog.stale()
                && self.capabilities.is_none()
                && self.capability_error.is_none()
            {
                self.load_capabilities(cx);
            }
            #[cfg(feature = "screen")]
            self.update_computer_preview(cx);
            self.cover_transcript(cx);
            self.pause_browser(cx);
            cx.notify();
        }
    }

    pub fn set_browser_preview_enabled(
        &mut self,
        enabled: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.previews.browser.is_some() == enabled {
            return;
        }
        self.previews.last = None;
        self.previews.browser = if enabled {
            let Ok(session) = Uuid::parse_str(&self.session_id) else {
                return;
            };
            let browser = cx.new(|cx| BrowserPreview::new(self.api.client.clone(), session, cx));
            cx.subscribe_in(&browser, window, |pane, browser, event, window, cx| {
                if pane.previews.browser.as_ref() != Some(browser) {
                    return;
                }
                match event {
                    BrowserPreviewEvent::LastTool(tool) => pane.previews.last = Some(*tool),
                    BrowserPreviewEvent::Dismissed => pane.dismiss_computer_preview(cx),
                    BrowserPreviewEvent::Visible(_) => {}
                }
                pane.sync_previews(window, cx);
            })
            .detach();
            Some(browser)
        } else {
            None
        };
        self.sync_previews(window, cx);
    }

    pub fn set_computer_preview_visible(
        &mut self,
        visible: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.previews.computer != visible {
            self.previews.computer = visible;
            self.sync_previews(window, cx);
        }
    }

    pub fn active_preview(&self) -> ChatPreview {
        self.previews.active
    }

    fn pause_browser(&self, cx: &mut Context<Self>) {
        if let Some(browser) = &self.previews.browser {
            let paused = !self.bot.writable() || self.previews.pause_browser();
            browser.update(cx, |view, cx| view.set_paused(paused, cx));
        }
    }

    pub(crate) fn sync_previews(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        #[cfg(feature = "screen")]
        self.update_computer_preview(cx);
        self.pause_browser(cx);
        let browser = self
            .previews
            .browser
            .as_ref()
            .is_some_and(|v| v.read(cx).is_visible());
        let app = self.transcript.read(cx).plugin_pip_visible();
        let shown = self.previews.preferred(browser, app);
        if shown != self.previews.shown {
            self.previews.shown = shown;
            if shown == ChatPreview::PluginApp {
                self.dismiss_live_preview(cx);
            }
            let live = matches!(shown, ChatPreview::Browser | ChatPreview::Computer);
            self.transcript
                .update(cx, |pane, cx| pane.set_live_preview(live, window, cx));
        }
        self.cover_transcript(cx);
    }

    pub(crate) fn dismiss_live_preview(&mut self, cx: &mut Context<Self>) {
        if let Some(view) = &self.previews.browser {
            view.update(cx, |view, cx| view.dismiss(cx));
        }
        self.dismiss_computer_preview(cx);
    }

    fn dismiss_computer_preview(&mut self, cx: &mut Context<Self>) {
        #[cfg(feature = "screen")]
        if self.previews.computer
            && let Some(view) = &self.previews.computer_view
        {
            view.update(cx, |view, cx| view.dismiss(cx));
        }
        self.previews.computer = false;
        self.pause_browser(cx);
    }

    fn cover_transcript(&mut self, cx: &mut Context<Self>) {
        if !cx.has_active_drag() {
            self.previews.file_drag = false;
        }
        let overlay = !self.bot.writable()
            || self.plugin.is_some()
            || self.setup.is_some()
            || self.menu.visible()
            || self.menu.picker.is_some()
            || self.loading_commands();
        let obscured = self.transcript.update(cx, |pane, cx| {
            pane.cover(self.previews.obscured(overlay), cx);
            pane.plugin_obscured()
        });
        if let Some(active) = self.previews.present(overlay || obscured) {
            cx.emit(active);
            cx.notify();
        }
    }

    pub(crate) fn live_preview(&mut self, cx: &mut Context<Self>) -> Option<gpui::AnyView> {
        self.cover_transcript(cx);
        #[cfg(feature = "screen")]
        self.update_computer_preview(cx);
        match self.active_preview() {
            ChatPreview::Browser => self.previews.browser.clone().map(Into::into),
            #[cfg(feature = "screen")]
            ChatPreview::Computer => self.previews.computer_view.clone().map(Into::into),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_overlay_wins_and_an_existing_live_preview_respects_the_last_tool() {
        let mut previews = Previews::default();
        assert_eq!(previews.preferred(false, true), ChatPreview::PluginApp);
        previews.shown = ChatPreview::PluginApp;
        assert_eq!(previews.preferred(true, true), ChatPreview::Browser);
        previews.shown = ChatPreview::Browser;
        assert_eq!(previews.preferred(true, true), ChatPreview::PluginApp);
        previews.computer = true;
        assert_eq!(previews.preferred(true, false), ChatPreview::Computer);
        assert!(previews.pause_browser());
        previews.last = Some(PreviewTool::Browser);
        assert!(!previews.pause_browser());
        assert_eq!(previews.preferred(false, false), ChatPreview::Computer);
        assert_eq!(previews.preferred(true, false), ChatPreview::Browser);
        previews.hidden_since = Some(std::time::Instant::now());
        assert!(previews.pause_browser());
    }

    #[test]
    fn opening_a_read_only_bot_thread_pauses_the_live_preview_and_keeps_it_for_back() {
        let mut previews = Previews {
            shown: ChatPreview::Browser,
            ..Default::default()
        };
        assert_eq!(previews.present(false), Some(ChatPreview::Browser));
        previews.thread = true;
        assert_eq!(previews.present(false), Some(ChatPreview::None));
        assert!(previews.pause_browser());
        previews.thread = false;
        assert!(!previews.pause_browser());
        assert_eq!(previews.present(false), Some(ChatPreview::Browser));
    }

    #[test]
    fn file_drags_cover_a_plugin_and_leave_other_overlays_in_charge_after_drop() {
        let mut previews = Previews {
            shown: ChatPreview::PluginApp,
            ..Default::default()
        };
        assert_eq!(previews.present(false), Some(ChatPreview::PluginApp));
        previews.file_drag = true;
        assert_eq!(previews.present(false), Some(ChatPreview::None));
        previews.file_drag = false;
        assert_eq!(previews.present(true), None);
        assert_eq!(previews.present(false), Some(ChatPreview::PluginApp));
    }

    #[test]
    fn covering_the_chat_suppresses_the_computer_overlay_without_losing_ownership() {
        let mut previews = Previews {
            shown: ChatPreview::Computer,
            ..Default::default()
        };
        assert_eq!(previews.present(false), Some(ChatPreview::Computer));
        previews.covered = true;
        assert_eq!(previews.present(false), Some(ChatPreview::None));
        previews.covered = false;
        assert_eq!(previews.present(true), None);
        assert_eq!(previews.present(false), Some(ChatPreview::Computer));
        previews.hidden_since = Some(std::time::Instant::now());
        assert_eq!(previews.present(false), Some(ChatPreview::None));
        assert_eq!(previews.shown, ChatPreview::Computer);
    }
}
