use super::{Failure, Message, Plugin, PluginDisplayMode};
use crate::{BrowserEvent, BrowserPane, BrowserRoute, Phase, error::PageError};
use gpui::{Context, Window};

impl BrowserPane {
    pub(crate) fn plugin_to_launch(&self) -> Option<Result<Plugin, Failure>> {
        let mut plugin = self.plugin.clone()?;
        if let Ok(Plugin::App {
            mode, switchable, ..
        }) = &mut plugin
            && let Some(display) = self.plugin_display()
        {
            *mode = display.mode;
            *switchable = self.handler.is_some();
        }
        Some(plugin)
    }

    pub(crate) fn plugin_message(
        &mut self,
        message: Message,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.plugin.is_none() || !matches!(self.phase, Phase::Showing) {
            return;
        }
        match message {
            Message::Title(title) => cx.emit(BrowserEvent::Title(title)),
            Message::Session(id) => cx.emit(BrowserEvent::OpenSession(id)),
            Message::Open(url) => cx.open_url(url.as_str()),
            Message::Chat { view_id, text } => {
                self.route(BrowserRoute::PluginMessage { view_id, text }, window, cx)
            }
            Message::Display(mode, id) => self.change_display(mode, id, window, cx),
            Message::Failed => self.show_error(PageError::plugin(Failure::Failed), cx),
            Message::Teardown => self.close_plugin(window, cx),
            Message::Layout(update) => {
                if let Some(display) = &mut self.plugin_display {
                    display.update(update);
                }
            }
        }
    }

    pub(super) fn close_plugin(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let mode = self.plugin_display().map(|display| display.mode);
        if mode == Some(PluginDisplayMode::Pip) && self.handler.is_some() {
            self.request_plugin_display(PluginDisplayMode::Inline, window, cx);
            return;
        }
        self.detach();
        self.phase = Phase::Closed;
        if mode != Some(PluginDisplayMode::Inline) {
            self.route(BrowserRoute::Close, window, cx);
        }
    }
}
