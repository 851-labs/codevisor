use gpui::{
    App, Bounds, Context, Entity, EventEmitter, FocusHandle, Focusable, ListAlignment, ListOffset,
    ListState, Pixels, Point, Size, Window, prelude::*, px,
};
use gpui_component::input::{InputEvent, InputState};

use super::{
    ModelPreferences, PickerEvent, PickerKind, PickerMenu, keys, preferences::ModelKey,
    results::Results,
};

pub struct ModelPicker {
    pub(super) search: Entity<InputState>,
    pub(super) width: Pixels,
    pub(super) results: Results,
    pub(super) scroll: ListState,
    pub(super) parked_pointer: Option<Point<Pixels>>,
    pub(super) discovery: Discovery,
    pub(super) available_height: Option<Pixels>,
    list_size: Option<Size<Pixels>>,
}

pub(super) enum Discovery {
    Complete,
    Loading { _task: gpui::Task<()> },
    Failed,
}

impl EventEmitter<PickerEvent> for ModelPicker {}

impl Focusable for ModelPicker {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.search.focus_handle(cx)
    }
}

impl ModelPicker {
    pub fn new(menu: PickerMenu, window: &mut Window, cx: &mut Context<Self>) -> Self {
        keys::install(cx);
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search"));
        search.update(cx, |input, cx| input.focus(window, cx));
        cx.subscribe_in(&search, window, |this, input, event: &InputEvent, w, cx| {
            if matches!(event, InputEvent::Change) {
                this.parked_pointer = Some(w.mouse_position());
                this.results.search(&input.read(cx).value());
                this.reset_scroll();
                cx.notify();
            }
        })
        .detach();
        if !cx.has_global::<ModelPreferences>() {
            cx.set_global(ModelPreferences::default());
        }
        if menu.kind == PickerKind::Models {
            cx.observe_global::<ModelPreferences>(|this, cx| {
                this.results
                    .refresh(None, &cx.global::<ModelPreferences>().saved);
                this.reset_scroll();
                cx.notify();
            })
            .detach();
        }
        let results = Results::new(menu, &cx.global::<ModelPreferences>().saved);
        let mut picker = Self {
            search,
            width: results.popup_width(window),
            results,
            scroll: ListState::new(0, ListAlignment::Top, px(48.)),
            parked_pointer: None,
            discovery: Discovery::Complete,
            available_height: None,
            list_size: None,
        };
        picker.reset_scroll();
        picker
    }

    pub fn kind(&self) -> PickerKind {
        self.results.menu.kind
    }

    pub(super) fn height_limit(&self, window: &Window, maximum: Pixels) -> Pixels {
        self.available_height
            .unwrap_or_else(|| window.viewport_size().height - px(24.))
            .clamp(px(1.), maximum)
    }

    #[cfg(feature = "ui-frames")]
    pub fn prepare_models_frame(
        &self,
        selected: Option<&super::Model>,
        window: &Window,
        cx: &App,
    ) -> anyhow::Result<bool> {
        use anyhow::{Context as _, ensure};

        ensure!(
            self.kind() == PickerKind::Models,
            "Expected the model chooser."
        );
        match self.discovery {
            Discovery::Loading { .. } => return Ok(false),
            Discovery::Failed => anyhow::bail!("Could not load the full model catalog."),
            Discovery::Complete => {}
        }
        if !self.focus_handle(cx).is_rendered(window) {
            return Ok(false);
        }
        let index = match selected {
            Some(model) => self
                .results
                .visible
                .iter()
                .position(|item| {
                    let row = &self.results.menu.rows[item.index];
                    row.selected
                        && matches!(&row.action, PickerEvent::Model(choice) if choice == model)
                })
                .context("The selected model is missing from the chooser.")?,
            None if self.results.visible.is_empty() => return Ok(true),
            None => 0,
        };
        let bounds = Bounds::new(Point::default(), window.viewport_size());
        let viewport = self.scroll.viewport_bounds().intersect(&bounds);
        if viewport.is_empty() {
            return Ok(false);
        }
        if self.row_visible(index, viewport) {
            return Ok(true);
        }
        self.scroll.scroll_to_reveal_item(index);
        Ok(false)
    }

    pub fn load_alternatives(&mut self, task: gpui::Task<()>, cx: &mut Context<Self>) {
        self.discovery = Discovery::Loading { _task: task };
        cx.notify();
    }

    pub fn finish_discovery(&mut self, failed: bool, cx: &mut Context<Self>) {
        self.discovery = if failed {
            Discovery::Failed
        } else {
            Discovery::Complete
        };
        cx.notify();
    }

    pub fn update_menu(&mut self, menu: PickerMenu, cx: &mut Context<Self>) {
        if menu != self.results.menu {
            self.results
                .refresh(Some(menu), &cx.global::<ModelPreferences>().saved);
            self.reset_scroll();
            cx.notify();
        }
    }

    pub(super) fn choose(&self, index: usize, cx: &mut Context<Self>) {
        if let Some(event) = self.results.action(index) {
            cx.emit(event);
        }
    }

    pub(super) fn toggle(&mut self, key: ModelKey, window: &mut Window, cx: &mut Context<Self>) {
        self.results.highlight(&key);
        self.parked_pointer = Some(window.mouse_position());
        ModelPreferences::toggle(key, cx);
        self.focus_handle(cx).focus(window, cx);
    }

    pub(super) fn hover(
        &mut self,
        index: usize,
        inside: bool,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        if self.parked_pointer == Some(window.mouse_position()) {
            return;
        }
        self.parked_pointer = None;
        self.results.hover(index, inside);
        cx.notify();
    }

    pub(super) fn reveal(&mut self) {
        self.list_size = None;
        if let Some(index) = self
            .results
            .index()
            .filter(|&i| i < self.results.visible.len())
        {
            self.scroll.scroll_to_reveal_item(index);
        }
    }

    fn reset_scroll(&mut self) {
        self.scroll
            .reset_with_uniform_height(self.results.visible.len(), px(24.));
        self.reveal();
    }

    pub(super) fn reveal_after_layout(&mut self, window: &Window) {
        let viewport = self.scroll.viewport_bounds();
        if viewport.is_empty() || self.list_size == Some(viewport.size) {
            return;
        }
        self.list_size = Some(viewport.size);
        let Some(index) = self.results.index().or_else(|| {
            self.results
                .visible
                .iter()
                .position(|item| self.results.menu.rows[item.index].selected)
        }) else {
            return;
        };
        if index >= self.results.visible.len() || self.row_visible(index, viewport) {
            return;
        }
        if self.scroll.bounds_for_item(index).is_some() {
            self.scroll.scroll_to_reveal_item(index);
        } else {
            self.scroll.scroll_to(ListOffset {
                item_ix: index,
                offset_in_item: px(0.),
            });
        }
        window.request_animation_frame();
    }

    fn row_visible(&self, index: usize, viewport: Bounds<Pixels>) -> bool {
        let tolerance = px(0.5);
        self.scroll.bounds_for_item(index).is_some_and(|row| {
            row.top() >= viewport.top() - tolerance && row.bottom() <= viewport.bottom() + tolerance
        })
    }
}

impl PickerKind {
    pub(super) fn placeholder(self) -> &'static str {
        match self {
            Self::Models => "Search models",
            Self::Parameters => "Search model parameters",
            Self::Modes => "Search modes",
        }
    }
}
