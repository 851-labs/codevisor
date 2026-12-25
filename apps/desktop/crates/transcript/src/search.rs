use crate::{
    TranscriptPane,
    find_index::{Bookmark, Index, Navigation, Results},
};
use desktop_ui::{muted, row};
use gpui::{
    App, Bounds, Context, Div, Entity, Focusable, Hsla, ListOffset, Pixels, Task, Window, div,
    prelude::*, px, rgb,
};
use gpui_component::{
    ActiveTheme, Disableable, IconName, Sizable,
    button::{Button, ButtonVariants},
    input::{Escape, Input, InputEvent, InputState},
};

const FIND_CLEARANCE: f32 = 60.;

fn match_offset(viewport: Bounds<Pixels>, row: Option<Bounds<Pixels>>) -> Option<Pixels> {
    if row
        .is_some_and(|bounds| bounds.top() < viewport.bottom() && bounds.bottom() > viewport.top())
    {
        return None;
    }
    Some(-(viewport.size.height * 0.3))
}

pub(crate) fn match_color(active: bool, cx: &App) -> Hsla {
    let (color, opacity) = match (active, cx.theme().is_dark()) {
        (true, false) => (0xff9500, 0.85),
        (true, true) => (0xff9f0a, 0.75),
        (false, false) => (0xffcc00, 0.5),
        (false, true) => (0xffd60a, 0.35),
    };
    rgb(color).opacity(opacity).into()
}

pub(crate) struct Search {
    input: Entity<InputState>,
    pub open: bool,
    pub results: Results,
    index: Index,
    navigation: Navigation,
    dirty_from: Option<usize>,
    task: Option<Task<()>>,
    pub generation: u64,
}

impl Search {
    pub fn new(window: &mut Window, cx: &mut Context<TranscriptPane>) -> Self {
        Self::from_bookmark(None, window, cx)
    }

    fn from_bookmark(
        mark: Option<Bookmark>,
        window: &mut Window,
        cx: &mut Context<TranscriptPane>,
    ) -> Self {
        let input = cx.new(|cx| {
            let state = InputState::new(window, cx).placeholder("Find in chat");
            if let Some(mark) = &mark {
                state.default_value(mark.query.to_string())
            } else {
                state
            }
        });
        cx.subscribe_in(&input, window, |pane, _, event: &InputEvent, window, cx| {
            if !pane.search.open {
                return;
            }
            match event {
                InputEvent::Change => pane.query_changed(cx),
                InputEvent::PressEnter { shift, .. } => pane.find_next(!*shift, window, cx),
                _ => {}
            }
        })
        .detach();
        Self {
            input,
            open: mark.is_some(),
            results: Results::default(),
            index: Index::default(),
            navigation: mark.map_or(Navigation::Idle, |mark| Navigation::Restoring(mark, 0)),
            dirty_from: None,
            task: None,
            generation: 0,
        }
    }

    pub(crate) fn bookmark(&self, cx: &App) -> Option<Bookmark> {
        if !self.open {
            return None;
        }
        let query = self.input.read(cx).value();
        if let Navigation::Restoring(saved, _) = &self.navigation
            && saved.query.as_ref() == query.as_ref()
        {
            return Some(saved.clone());
        }
        Bookmark::capture(&query, &self.results)
    }

    pub fn take_reveal(&mut self) -> bool {
        self.navigation.take_reveal()
    }

    pub fn cancel_reveal(&mut self) {
        self.navigation = Navigation::Idle;
    }

    fn invalidate(&mut self, keep: usize) {
        self.dirty_from = Some(self.dirty_from.map_or(keep, |from| from.min(keep)));
    }

    fn publish(&mut self, keep: usize, index: Index, mut results: Results) -> bool {
        if keep > 0 && results.query != self.results.query {
            self.invalidate(0);
            return false;
        }
        self.generation += 1;
        if keep > 0 {
            if !self.results.replace_suffix(keep, results) {
                self.cancel_reveal();
            }
            return false;
        }
        let reveal = self.navigation.publish(&mut results, &self.results);
        self.index = index;
        self.results = results;
        reveal
    }

    fn clear_results(&mut self) {
        self.task = None;
        self.dirty_from = None;
        self.results = Results::default();
        self.cancel_reveal();
        self.generation += 1;
    }
}

impl TranscriptPane {
    pub(crate) fn restore_find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.ready
            && !self.search.open
            && let Some(cache) = &mut self.cache
            && let Some(mark) = cache.take_find()
        {
            self.search = Search::from_bookmark(Some(mark), window, cx);
            self.refresh_search(0, cx);
        }
    }

    fn cancel_target_reveals(&mut self) {
        self.quote = Default::default();
        self.tool_reveal = None;
    }

    pub fn find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(viewer) = self.bot_thread.viewer() {
            return viewer.update(cx, |pane, cx| pane.find(window, cx));
        }
        self.cancel_position_restore();
        self.dismiss_viewer(window, cx);
        self.clear_transcript_selection(window, cx);
        if !self.search.open {
            self.search.open = true;
            self.query_changed(cx);
        }
        self.search.input.update(cx, |input, cx| {
            input.focus(window, cx);
            input.select_all(window, cx);
        });
        cx.notify();
    }

    pub fn find_next(&mut self, forward: bool, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(viewer) = self.bot_thread.viewer() {
            return viewer.update(cx, |pane, cx| pane.find_next(forward, window, cx));
        }
        if !self.search.open {
            self.find(window, cx);
            return;
        }
        if self
            .search
            .navigation
            .step(forward, &mut self.search.results)
        {
            self.search.generation += 1;
            self.reveal_hit(cx);
        }
    }

    pub(crate) fn find_focused(&self, window: &Window, cx: &App) -> bool {
        self.search.open && self.search.input.focus_handle(cx).is_focused(window)
    }

    pub(crate) fn refresh_search(&mut self, keep: usize, cx: &mut Context<Self>) {
        if !self.search.open {
            return;
        }
        if self.search.task.is_some() {
            self.search.invalidate(keep);
            return;
        }
        self.search_rows(keep, 0, cx);
    }

    fn query_changed(&mut self, cx: &mut Context<Self>) {
        let start = self
            .search
            .results
            .current()
            .and_then(|hit| hit.locate(&self.rows))
            .unwrap_or_else(|| self.list.logical_scroll_top().item_ix);
        self.cancel_target_reveals();
        self.search.clear_results();
        cx.notify();
        if self.search.input.read(cx).value().is_empty() {
            return;
        }
        self.search.navigation = Navigation::Searching(0);
        self.search_rows(0, start, cx);
    }

    fn search_rows(&mut self, keep: usize, start: usize, cx: &mut Context<Self>) {
        let query = self.search.input.read(cx).value();
        if query.is_empty() {
            return;
        }
        let rows = self.rows[keep..].to_vec();
        let index = self.search.index.for_refresh(keep);
        self.search.task = Some(desktop_ui::run(
            cx,
            async move { Ok(index.search(&rows, &query, start)) },
            move |pane, result, cx| {
                pane.search.task = None;
                let Ok((index, results)) = result else {
                    pane.search.cancel_reveal();
                    pane.search.dirty_from = None;
                    return;
                };
                if pane.search.publish(keep, index, results) {
                    pane.reveal_hit(cx);
                }
                if let Some(from) = pane.search.dirty_from.take() {
                    pane.refresh_search(from, cx);
                }
            },
        ));
    }

    fn reveal_hit(&mut self, cx: &mut Context<Self>) {
        if let Some(hit) = self.search.results.current()
            && let Some(item_ix) = hit.locate(&self.rows)
        {
            self.cancel_target_reveals();
            if let Some(offset_in_item) = match_offset(
                self.list.viewport_bounds(),
                self.list.bounds_for_item(item_ix),
            ) {
                self.list.pause_following_tail();
                self.list.scroll_to(ListOffset {
                    item_ix,
                    offset_in_item,
                });
            }
            cx.notify();
        }
    }

    pub(crate) fn close_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.search.clear_results();
        self.search.open = false;
        self.search.index = Index::default();
        self.focus.focus(window, cx);
        cx.notify();
    }

    pub(crate) fn find_bar(&self, cx: &mut Context<Self>) -> Div {
        let count = self.search.results.count;
        let label = if count == 0 {
            "No results".to_owned()
        } else {
            format!("{} of {count}", self.search.results.active + 1)
        };
        let button = |id: &'static str, icon, label: &'static str, help: &'static str| {
            Button::new(id)
                .ghost()
                .small()
                .size(px(26.))
                .icon(icon)
                .accessibility_label(label)
                .tooltip(help)
        };
        let previous = button(
            "previous",
            IconName::ChevronUp,
            "Previous match",
            "Previous match (⇧↩)",
        )
        .disabled(count == 0)
        .on_click(cx.listener(|pane, _, window, cx| pane.find_next(false, window, cx)));
        let next = button(
            "next",
            IconName::ChevronDown,
            "Next match",
            "Next match (↩)",
        )
        .disabled(count == 0)
        .on_click(cx.listener(|pane, _, window, cx| pane.find_next(true, window, cx)));
        let controls = row()
            .occlude()
            .w(px(340.))
            .max_w(gpui::relative(0.92))
            .h(px(36.))
            .rounded_full()
            .shadow_md()
            .gap(px(6.))
            .pl(px(12.))
            .pr(px(4.))
            .bg(cx.theme().background)
            .border_1()
            .border_color(cx.theme().border)
            .capture_action(cx.listener(|pane, _: &Escape, window, cx| {
                pane.close_search(window, cx);
                cx.stop_propagation();
            }))
            .child(
                div().flex_1().min_w_0().child(
                    Input::new(&self.search.input)
                        .small()
                        .aria_label("Find in chat")
                        .appearance(false)
                        .prefix(desktop_ui::icon(IconName::Search, 13.)),
                ),
            )
            .when(!self.search.input.read(cx).value().is_empty(), |bar| {
                bar.child(muted(label, cx).text_size(px(12.)).whitespace_nowrap())
            })
            .child(row().child(previous).child(next))
            .child(
                button("close-find", IconName::Close, "Close find", "Close (esc)")
                    .on_click(cx.listener(|pane, _, window, cx| pane.close_search(window, cx))),
            );
        row()
            .w_full()
            .h(px(FIND_CLEARANCE))
            .flex_none()
            .justify_end()
            .pr(px(16.))
            .child(controls)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, size};

    #[test]
    fn find_uses_the_list_below_the_controls_and_leaves_visible_rows_in_place() {
        let bounds = |top, height| Bounds::new(point(px(0.), px(top)), size(px(640.), px(height)));
        let viewport = bounds(FIND_CLEARANCE, 500.);
        assert_eq!(match_offset(viewport, Some(bounds(60., 48.))), None);
        assert_eq!(match_offset(viewport, Some(bounds(-40., 800.))), None);
        assert_eq!(
            match_offset(viewport, Some(bounds(560., 48.))),
            Some(px(-150.))
        );
        assert_eq!(match_offset(viewport, None), Some(px(-150.)));
    }
}
