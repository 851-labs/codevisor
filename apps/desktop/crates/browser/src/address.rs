use crate::{
    BrowserEvent, BrowserPane, Controls, Phase,
    error::PageError,
    history::{History, HistoryEvent},
    location, platform,
    suggestions::{self, Suggestions},
};
use gpui::{Context, Entity, Focusable, Window};
use gpui_component::input::{InputEvent, InputState};

impl BrowserPane {
    pub(super) fn address_event(
        &mut self,
        field: &Entity<InputState>,
        event: &InputEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            InputEvent::Focus => self.edit_address(window, cx),
            InputEvent::Blur => self.finish_edit(window, cx),
            InputEvent::Change => self.suggest(field, window, cx),
            InputEvent::PressEnter { .. } if field.read(cx).is_composing() => return,
            InputEvent::PressEnter { .. } => {
                let selected = self
                    .controls
                    .as_ref()
                    .and_then(|c| c.suggestions.items.get(c.suggestions.selected?));
                let value = selected
                    .map(|i| i.value.clone())
                    .unwrap_or_else(|| field.read(cx).value().to_string());
                self.submit(&value, window, cx);
            }
        }
        cx.notify();
    }

    pub(super) fn history_event(
        &mut self,
        _: &Entity<History>,
        event: &HistoryEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(c) = &mut self.controls else { return };
        match event {
            HistoryEvent::Loaded => {
                if !c.editing || c.last_input.is_empty() || c.suggestions.selected.is_some() {
                    return;
                }
                let field = c.address.clone();
                if field.read(cx).value().as_str() != c.last_input {
                    return;
                }
                c.last_input.clear();
                self.suggest(&field, window, cx);
            }
            HistoryEvent::Reset => {
                self.detach();
                self.publication = None;
                self.controls = None;
                self.page = crate::Page::new(None);
                self.phase = Phase::Closed;
            }
            HistoryEvent::Cleared => {
                c.document.clear_icons();
                if c.editing
                    && c.suggestions.completion.as_deref()
                        == Some(c.address.read(cx).value().as_str())
                {
                    c.address.update(cx, |field, cx| {
                        field.set_value(c.last_input.clone(), window, cx)
                    });
                }
                c.dismiss_suggestions();
            }
        }
        cx.notify();
    }

    pub(super) fn edit_address(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.activation.cancel();
        let Some(c) = &mut self.controls else { return };
        let already_editing = c.editing;
        c.zoom_popover = None;
        c.editing = true;
        c.show_downloads = false;
        c.dismiss_suggestions();
        c.address.update(cx, |field, cx| {
            if !already_editing {
                field.set_value(location::editable(&self.page.url), window, cx);
            }
            if !field.focus_handle(cx).is_focused(window) {
                field.focus(window, cx);
            }
            field.select_all(window, cx);
        });
    }

    pub(super) fn finish_edit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(c) = &mut self.controls else { return };
        c.editing = false;
        c.dismiss_suggestions();
        self.update_address(window, cx);
    }

    pub(super) fn update_address(&self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(c) = &self.controls
            && !c.editing
        {
            let value = location::display(&self.page.url);
            c.address.update(cx, |field, cx| {
                if field.value().as_str() != value {
                    field.set_value(value, window, cx);
                }
            });
        }
    }

    fn suggest(&mut self, field: &Entity<InputState>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(c) = &mut self.controls else { return };
        c.query = None;
        if !c.editing || field.read(cx).is_composing() {
            c.dismiss_suggestions();
            return;
        }
        let value = field.read(cx).value();
        c.suggestions = c.history.read(cx).recent.suggest(&value);
        c.results_scroll.scroll_to_top_of_item(0);
        if value.len() > c.last_input.len()
            && field.read(cx).cursor() == value.len()
            && let Some(completion) = &c.suggestions.completion
            && completion.starts_with(value.as_str())
        {
            field.update(cx, |field, cx| {
                field.set_value(completion.clone(), window, cx);
                field.set_selected_range(value.len()..completion.len(), cx);
            });
        }
        c.last_input = value.to_string();
        let Some(query) = c.suggestions.remote.clone() else {
            return;
        };
        let Some((proxy, _)) = self.session.as_ref().and_then(|s| s.browser.as_ref()) else {
            return;
        };
        let Some(search) = proxy.web.clone() else {
            return;
        };
        c.query = Some(desktop_ui::run(
            cx,
            async move {
                let values = suggestions::fetch(search, &query).await?;
                Ok((query, values))
            },
            |pane, result, _| {
                if let Ok((query, values)) = result
                    && let Some(c) = &mut pane.controls
                {
                    c.suggestions.extend(&query, values);
                }
            },
        ));
    }

    pub(super) fn submit(&mut self, value: &str, window: &mut Window, cx: &mut Context<Self>) {
        if self.controls.is_none() {
            return;
        }
        if let Some(id) = location::session(value.trim()) {
            self.finish_edit(window, cx);
            self.focus_page(window, cx);
            cx.emit(BrowserEvent::OpenSession(id));
            return;
        }
        self.activation.cancel();
        self.diagnosis = None;
        let Some(target) = location::address_bar(value) else {
            if matches!(self.phase, Phase::Opening) {
                self.detach();
            }
            self.finish_edit(window, cx);
            self.show_error(PageError::address(), cx);
            window.focus(&self.focus, cx);
            return;
        };
        self.page.url = target;
        self.page.begin_loading();
        if let Some(c) = &mut self.controls {
            c.zoom_popover = None;
            c.document.reset();
        }
        self.finish_edit(window, cx);
        if let Some(session) = &self.session
            && !matches!(self.phase, Phase::Opening)
        {
            self.phase = Phase::Showing;
            session.view.navigate(&platform::target(&self.page.url));
        } else {
            self.start(crate::Start::Load, window, cx);
        }
        self.focus_page(window, cx);
        cx.notify();
    }
}

impl Controls {
    pub(super) fn dismiss_suggestions(&mut self) {
        self.query = None;
        self.suggestions = Suggestions::default();
        self.last_input.clear();
    }
}
