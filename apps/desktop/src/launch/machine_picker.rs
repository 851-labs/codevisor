mod choices;
mod keys;
mod results;
mod rows;
#[cfg(test)]
mod tests;
mod view;

use desktop_bots::MachineFavorites;
use desktop_chat::model_picker::PickerTrigger;
use desktop_machines::ChatMachines;
use desktop_ui::{Spinner, material, row};
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, ListAlignment, ListOffset,
    ListState, Pixels, Point, Window, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonCustomVariant, ButtonVariants},
    input::{InputEvent, InputState},
};
use results::{Action, Results, Target};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Choice {
    Machine(String),
    Sandbox(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Event {
    Choose(Choice),
    ManageMachines,
    ManageSandboxes,
    Refresh,
    Dismiss,
}

pub(super) struct MachinePicker {
    current: Choice,
    search: Entity<InputState>,
    results: Results,
    scroll: ListState,
    parked_pointer: Option<Point<Pixels>>,
}

impl EventEmitter<Event> for MachinePicker {}

impl Focusable for MachinePicker {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.search.focus_handle(cx)
    }
}

pub(super) fn trigger(
    current: &Choice,
    catalog: &ChatMachines,
    busy: bool,
    disabled: bool,
    cx: &App,
    press: impl Fn(&(), &mut Window, &mut App) + 'static,
) -> PickerTrigger {
    let (title, image) = current.chip(catalog);
    let hover = cx.theme().foreground.opacity(0.06);
    let button = Button::new("machine")
        .custom(ButtonCustomVariant::new(cx).hover(hover).active(hover))
        .small()
        .h(px(26.))
        .pl(px(8.))
        .pr(px(6.))
        .min_w_0()
        .max_w_full()
        .rounded(px(13.))
        .active(|button| button.opacity(0.8))
        .accessibility_id("machine")
        .accessibility_label("Machine")
        .tooltip("Choose which machine this chat runs on")
        .child(
            material::control(cx)
                .gap(px(6.))
                .child(
                    row()
                        .w(px(14.))
                        .flex_none()
                        .justify_center()
                        .pb(px(2.))
                        .child(image.view(18, material::secondary(cx))),
                )
                .child(div().min_w_0().truncate().child(title.to_owned()))
                .when(busy, |label| label.child(Spinner::new().xsmall())),
        );
    PickerTrigger::new(button, title.to_owned(), disabled, press).when(busy, |trigger| {
        trigger.a11y_synthetic_children(|tree| tree.parent_node().set_busy())
    })
}

const SEARCH: &str = "Search machines";
const ROW: f32 = 24.;
const DIVIDER: f32 = 11.;
const INPUT: f32 = 28.;
const INSET: f32 = 5.;
const GAP: f32 = 4.;

impl MachinePicker {
    pub(super) fn new(
        current: Choice,
        catalog: ChatMachines,
        loading: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        keys::install(cx);
        let search = cx.new(|cx| InputState::new(w, cx).placeholder(SEARCH));
        search.update(cx, |input, cx| input.focus(w, cx));
        cx.subscribe_in(&search, w, |this, input, event: &InputEvent, w, cx| {
            if matches!(event, InputEvent::Change) && this.results.search(&input.read(cx).value()) {
                this.parked_pointer = Some(w.mouse_position());
                this.reset_scroll(None);
                cx.notify();
            }
        })
        .detach();
        cx.observe_global::<MachineFavorites>(|this, cx| {
            this.update_results(|results| results.favorites(MachineFavorites::ids(cx)));
            cx.notify();
        })
        .detach();

        let mut results = Results::default();
        results.refresh(catalog, loading, MachineFavorites::ids(cx));
        let scroll = ListState::new(results.len(), ListAlignment::Top, px(ROW * 2.))
            .with_uniform_item_height(px(ROW));
        Self {
            current,
            search,
            results,
            scroll,
            parked_pointer: None,
        }
    }

    pub(super) fn refresh(&mut self, catalog: ChatMachines, loading: bool, cx: &mut Context<Self>) {
        self.update_results(|results| results.refresh(catalog, loading, MachineFavorites::ids(cx)));
        cx.notify();
    }

    pub(super) fn height(&self) -> f32 {
        let rows = self.results.total() as f32 * ROW;
        let list = (rows + self.results.divider_count() as f32 * DIVIDER).max(64.);
        let footer = 1. + GAP + 2. * ROW;
        (2. * INSET + INPUT + 2. * GAP + list + footer).min(400.)
    }

    fn update_results(&mut self, update: impl FnOnce(&mut Results)) {
        let offset = self.scroll.logical_scroll_top();
        let anchor = self
            .results
            .item(offset.item_ix)
            .filter(|_| offset.item_ix > 0)
            .map(|item| item.choice.clone());
        update(&mut self.results);
        let position = anchor.and_then(|choice| self.results.position(&choice));
        self.reset_scroll(position.map(|item_ix| ListOffset { item_ix, ..offset }));
    }

    fn reset_scroll(&self, offset: Option<ListOffset>) {
        self.scroll
            .reset_with_uniform_height(self.results.len(), px(ROW));
        if let Some(offset) = offset {
            self.scroll.scroll_to(offset);
        }
        self.reveal();
    }

    fn reveal(&self) {
        if let Some(index) = self.results.active_index() {
            self.scroll.scroll_to_reveal_item(index);
        }
    }

    fn hover(&mut self, target: Target, inside: bool, w: &Window, cx: &mut Context<Self>) {
        if self.parked_pointer == Some(w.mouse_position()) {
            return;
        }
        self.parked_pointer = None;
        self.results.hover(target, inside);
        cx.notify();
    }

    fn activate(&mut self, target: &Target, w: &mut Window, cx: &mut Context<Self>) {
        match self.results.action(target) {
            Some(Action::Emit(event)) => cx.emit(event),
            Some(Action::Toggle(id)) => {
                self.parked_pointer = Some(w.mouse_position());
                if self.results.active.as_ref() != Some(target) {
                    self.results.active = target.choice().cloned().map(Target::Row);
                }
                MachineFavorites::toggle(&id, cx);
                self.focus_handle(cx).focus(w, cx);
            }
            None => {}
        }
    }

    fn request_refresh(&self, cx: &mut Context<Self>) {
        if !self.results.loading {
            cx.emit(Event::Refresh);
        }
    }
}
