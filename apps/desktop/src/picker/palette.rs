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
    pub(super) cursor: Option<usize>,
    pub(super) portraits: Option<super::portraits::Portraits>,
    pub(super) revision: u64,
    committed: bool,
    pub(super) scroll: ListState,
    query: String,
    parked: Point<Pixels>,
    _keys: Subscription,
}

impl EventEmitter<Pick> for Palette {}
pub(crate) struct RefreshWorkspaces;
impl EventEmitter<RefreshWorkspaces> for Palette {}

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
            cursor: Some(0),
            portraits: None,
            revision: 0,
            committed: false,
            query: String::new(),
            parked: window.mouse_position(),
            _keys: keys,
        }
    }

    pub(crate) fn height(&self) -> f32 {
        self.results.height()
    }

    pub(crate) fn selected_index(&self) -> Option<usize> {
        self.results.selected(self.cursor?)
    }

    pub(crate) fn committed(&self) -> bool {
        self.committed
    }

    pub(super) fn select(&mut self, index: usize, cx: &mut Context<Self>) {
        if !self.committed {
            self.committed = true;
            cx.emit(Pick::Selected(index));
        }
    }

    pub(crate) fn replace_choice(&mut self, index: usize, next: super::Choice) {
        if let Some(choice) = self
            .sections
            .iter_mut()
            .flat_map(|s| &mut s.choices)
            .nth(index)
        {
            *choice = next;
        }
    }

    pub(crate) fn update_workspaces(
        &mut self,
        start: usize,
        workspaces: Vec<Section>,
        keep: Option<usize>,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        let empty = self.results.items.is_empty();
        self.sections.truncate(start);
        self.sections.extend(workspaces);
        self.results = Results::filter(&self.sections, &self.query);
        self.cursor = if empty {
            Some(0)
        } else {
            keep.and_then(|idx| self.results.items.iter().position(|hit| hit.index == idx))
        };
        self.reset_scroll(window);
        if let Some(cursor) = self.cursor.filter(|c| *c > 0) {
            self.center(cursor);
        }
        cx.notify();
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
        self.cursor = Some(0);
        self.reset_scroll(window);
        cx.notify();
    }

    fn reset_scroll(&mut self, window: &Window) {
        self.revision = self.revision.wrapping_add(1);
        self.parked = window.mouse_position();
        self.scroll
            .reset_with_uniform_height(self.results.rows.len(), px(ITEM_HEIGHT));
    }

    fn center(&self, cursor: usize) {
        let height = f32::from(self.scroll.viewport_bounds().size.height);
        if let Some(offset) = self.results.centered(cursor, height) {
            self.scroll.scroll_to(offset);
        }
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
            Key::Select(index) => self.select(index, cx),
            Key::Accept => {
                if let Some(index) = self.selected_index() {
                    self.select(index, cx);
                }
            }
            Key::Move(movement) => {
                let count = self.results.items.len();
                let next = self.cursor.map_or_else(
                    || match movement {
                        desktop_ui::choices::Movement::Up | desktop_ui::choices::Movement::Last => {
                            count.saturating_sub(1)
                        }
                        _ => 0,
                    },
                    |cursor| movement.clamped(cursor, count),
                );
                self.parked = window.mouse_position();
                if self.cursor != Some(next) {
                    self.cursor = Some(next);
                    self.center(next);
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
        if self.cursor != Some(cursor) && cursor < self.results.items.len() {
            self.cursor = Some(cursor);
            cx.notify();
        }
    }
}

#[cfg(all(
    debug_assertions,
    feature = "ui-frames",
    any(target_os = "macos", target_os = "linux")
))]
impl Palette {
    pub(crate) fn set_frame_query(
        &mut self,
        query: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.input
            .update(cx, |input, cx| input.replace(query.to_owned(), window, cx));
    }

    pub(crate) fn matches_frame_query(&self, query: &str, cx: &gpui::App) -> bool {
        !self.committed
            && self.input.read(cx).value().as_ref() == query
            && self.query == query.trim()
            && (self.results.items.is_empty() || self.cursor == Some(0))
    }

    pub(crate) fn reset_frame_cursor(&mut self, cx: &mut Context<Self>) {
        self.cursor = Some(0);
        cx.notify();
    }
}
