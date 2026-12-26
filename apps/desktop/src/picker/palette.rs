use super::{
    Pick,
    results::{ITEM_HEIGHT, Results, Section},
    shortcuts::Key,
};
use gpui::{
    Context, Entity, EventEmitter, Focusable, InputPreference, KeystrokeEvent, ListAlignment,
    ListState, Pixels, Point, Subscription, Window, prelude::*, px,
};
use gpui_component::input::{InputEvent, InputState};

pub(crate) enum PaletteScope {
    Application,
    Workspace,
}

pub(crate) struct Palette {
    pub(super) empty: &'static str,
    pub(super) input: Entity<InputState>,
    pub(super) sections: Vec<Section>,
    pub(super) results: Results,
    pub(super) cursor: usize,
    pub(super) scroll: ListState,
    query: String,
    parked: Point<Pixels>,
    _keys: Subscription,
}

impl EventEmitter<Pick> for Palette {}

impl Palette {
    pub(crate) fn new(
        sections: Vec<Section>,
        scope: PaletteScope,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let (placeholder, empty) = match scope {
            PaletteScope::Application => ("Search commands…", "No matching commands"),
            PaletteScope::Workspace => (
                "Search commands and workspaces…",
                "No matching commands or workspaces",
            ),
        };
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(placeholder));
        cx.subscribe_in(
            &input,
            window,
            |this, input, event: &InputEvent, window, cx| {
                if matches!(event, InputEvent::Change) {
                    let value = input.read(cx).value();
                    this.filter(value.trim(), window, cx);
                }
            },
        )
        .detach();
        let listener = cx.listener(Self::key);
        let keys = cx.intercept_keystrokes(listener);
        input.update(cx, |field, cx| field.focus(window, cx));
        let results = Results::filter(&sections, "");
        Self {
            empty,
            input,
            sections,
            scroll: ListState::new(results.rows.len(), ListAlignment::Top, px(100.))
                .with_uniform_item_height(px(ITEM_HEIGHT)),
            results,
            cursor: 0,
            query: String::new(),
            parked: window.mouse_position(),
            _keys: keys,
        }
    }

    pub(crate) fn height(&self) -> f32 {
        self.results.height()
    }

    pub(crate) fn refresh_workspaces(
        &mut self,
        lookup: impl Fn(desktop_core::ConnectionId, &str) -> super::Glyph,
    ) -> bool {
        let mut changed = false;
        for section in &mut self.sections {
            for choice in &mut section.choices {
                changed |= choice.refresh_workspace(&lookup);
            }
        }
        changed
    }

    fn filter(&mut self, query: &str, window: &Window, cx: &mut Context<Self>) {
        if self.query == query {
            return;
        }
        self.query = query.to_owned();
        self.results = Results::filter(&self.sections, query);
        self.cursor = 0;
        self.parked = window.mouse_position();
        self.scroll
            .reset_with_uniform_height(self.results.rows.len(), px(ITEM_HEIGHT));
        cx.notify();
    }

    fn key(&mut self, event: &KeystrokeEvent, window: &mut Window, cx: &mut Context<Self>) {
        let input = self.input.read(cx);
        if !input.focus_handle(cx).is_focused(window)
            || input.is_composing()
            || event.input_preference == InputPreference::CharacterInput
        {
            return;
        }
        let shortcuts = self.results.shortcuts(&self.sections);
        let Some(key) = Key::resolve(&event.keystroke, shortcuts, cfg!(target_os = "macos")) else {
            return;
        };
        cx.stop_propagation();
        window.prevent_default();
        match key {
            Key::Cancel => cx.emit(Pick::Cancel),
            Key::Select(index) => cx.emit(Pick::Selected(index)),
            Key::Accept => {
                if let Some(index) = self.results.selected(self.cursor) {
                    cx.emit(Pick::Selected(index));
                }
            }
            Key::Move(movement) => {
                let next = movement.clamped(self.cursor, self.results.items.len());
                self.parked = window.mouse_position();
                if next != self.cursor {
                    self.cursor = next;
                    let height = f32::from(self.scroll.viewport_bounds().size.height);
                    if let Some(offset) = self.results.centered(next, height) {
                        self.scroll.scroll_to(offset);
                    }
                    cx.notify();
                }
            }
        }
    }

    pub(super) fn hover(&mut self, cursor: usize, position: Point<Pixels>, cx: &mut Context<Self>) {
        if position == self.parked {
            return;
        }
        self.parked = position;
        if self.cursor != cursor && cursor < self.results.items.len() {
            self.cursor = cursor;
            cx.notify();
        }
    }
}
