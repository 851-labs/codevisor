use crate::{
    TranscriptPane,
    find_index::{Index, Results},
};
use desktop_ui::{muted, row};
use gpui::{Context, Div, Entity, KeyDownEvent, ListOffset, Task, Window, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Disableable, IconName, Sizable,
    button::{Button, ButtonVariants},
    input::{Escape, Input, InputEvent, InputState},
};
pub(crate) struct Search {
    pub input: Entity<InputState>,
    pub open: bool,
    pub results: Results,
    index: Index,
    pending: isize,
    dirty: bool,
    task: Option<Task<()>>,
    pub generation: u64,
}

impl Search {
    pub fn new(window: &mut Window, cx: &mut Context<TranscriptPane>) -> Self {
        let input = cx.new(|cx| InputState::new(window, cx).placeholder("Find in chat"));
        cx.subscribe(&input, |pane, _, event: &InputEvent, cx| match event {
            InputEvent::Change => pane.search_rows(true, cx),
            InputEvent::PressEnter { shift, .. } => pane.advance(*shift, cx),
            _ => {}
        })
        .detach();
        Self {
            input,
            open: false,
            results: Results::default(),
            index: Index::default(),
            pending: 0,
            dirty: false,
            task: None,
            generation: 0,
        }
    }
}

impl TranscriptPane {
    pub(crate) fn search_rows(&mut self, reset: bool, cx: &mut Context<Self>) {
        if !reset && self.search.task.is_some() {
            self.search.dirty = true;
            return;
        }
        let query = self.search.input.read(cx).value();
        self.search.task = None;
        self.search.dirty = false;
        let start = self
            .search
            .results
            .current()
            .and_then(|r| self.rows.iter().position(|line| line.id() == r.id))
            .unwrap_or_else(|| self.list.logical_scroll_top().item_ix);
        if reset {
            self.search.results = Results::default();
            self.search.generation += 1;
            self.search.pending = 0;
            cx.notify();
        }
        if query.is_empty() {
            return;
        }
        let rows = self.rows.clone();
        let index = self.search.index.clone();
        self.search.task = Some(desktop_ui::run(
            cx,
            async move { Ok(index.search(&rows, &query, start)) },
            move |pane, result, cx| {
                pane.search.task = None;
                let Ok((index, mut results)) = result else {
                    return;
                };
                if !reset {
                    results.preserve(&pane.search.results);
                }
                results.advance(std::mem::take(&mut pane.search.pending));
                pane.search.index = index;
                pane.search.results = results;
                pane.search.generation += 1;
                if reset {
                    pane.reveal_hit(cx);
                }
                if pane.search.dirty {
                    pane.search_rows(false, cx);
                }
            },
        ));
    }

    fn advance(&mut self, reverse: bool, cx: &mut Context<Self>) {
        let delta = if reverse { -1 } else { 1 };
        if self.search.task.is_some() && self.search.results.count == 0 {
            self.search.pending += delta;
            return;
        }
        self.search.results.advance(delta);
        self.search.generation += 1;
        self.reveal_hit(cx);
    }

    fn reveal_hit(&mut self, cx: &mut Context<Self>) {
        if let Some(hit) = self.search.results.current()
            && let Some(item_ix) = self.rows.iter().position(|r| r.id() == hit.id)
        {
            self.list.scroll_to(ListOffset {
                item_ix,
                offset_in_item: px(-52.),
            });
            cx.notify();
        }
    }

    fn close_search(&mut self, cx: &mut Context<Self>) {
        self.search.task = None;
        self.search.open = false;
        self.search.results = Results::default();
        self.search.index = Index::default();
        self.search.generation += 1;
        cx.notify();
    }

    pub(crate) fn find_bar(&self, cx: &mut Context<Self>) -> Div {
        let count = self.search.results.count;
        let label = if count == 0 {
            "No results".to_owned()
        } else {
            format!("{} of {count}", self.search.results.active + 1)
        };
        row()
            .absolute()
            .right(px(16.))
            .top(px(12.))
            .occlude()
            .w(px(340.))
            .max_w(gpui::relative(0.92))
            .h(px(36.))
            .rounded_full()
            .shadow_md()
            .gap(px(4.))
            .pl(px(12.))
            .pr(px(4.))
            .bg(cx.theme().background)
            .border_1()
            .border_color(cx.theme().border)
            .capture_action(cx.listener(|pane, _: &Escape, window, cx| {
                pane.close_search(cx);
                pane.focus.focus(window, cx);
                cx.stop_propagation();
            }))
            .on_key_down(cx.listener(|pane, event: &KeyDownEvent, _, cx| {
                if event.keystroke.key == "escape" {
                    pane.close_search(cx);
                    cx.stop_propagation();
                }
            }))
            .child(
                div().flex_1().min_w_0().child(
                    Input::new(&self.search.input)
                        .small()
                        .appearance(false)
                        .prefix(desktop_ui::icon(IconName::Search, 13.)),
                ),
            )
            .when(!self.search.input.read(cx).value().is_empty(), |bar| {
                bar.child(muted(label, cx).text_size(px(11.)))
            })
            .child(
                Button::new("previous")
                    .ghost()
                    .small()
                    .disabled(count == 0)
                    .icon(IconName::ChevronUp)
                    .tooltip("Previous match")
                    .on_click(cx.listener(|pane, _, _, cx| pane.advance(true, cx))),
            )
            .child(
                Button::new("next")
                    .ghost()
                    .small()
                    .disabled(count == 0)
                    .icon(IconName::ChevronDown)
                    .tooltip("Next match")
                    .on_click(cx.listener(|pane, _, _, cx| pane.advance(false, cx))),
            )
            .child(
                Button::new("close-find")
                    .ghost()
                    .small()
                    .icon(IconName::Close)
                    .tooltip("Close find")
                    .on_click(cx.listener(|pane, _, _, cx| pane.close_search(cx))),
            )
    }
}
