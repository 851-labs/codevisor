#[cfg(all(debug_assertions, feature = "ui-frames"))]
mod frame;

mod bar;

use crate::{
    TranscriptPane,
    find_index::{Bookmark, Index, Navigation, Results},
};
use gpui::{
    App, Bounds, Context, Entity, Focusable, Hsla, ListOffset, ListState, Pixels, Task, Window,
    prelude::*, px, rgb,
};
use gpui_component::{
    ActiveTheme,
    input::{InputEvent, InputState},
};

const FIND_CLEARANCE: f32 = 60.;

fn match_offset(viewport: Bounds<Pixels>, row: Option<Bounds<Pixels>>) -> Option<Pixels> {
    if row.is_some_and(|bounds| {
        bounds.top() < viewport.bottom()
            && bounds.bottom() > viewport.top() + px(FIND_CLEARANCE).min(viewport.size.height * 0.5)
    }) {
        return None;
    }
    let top = px(FIND_CLEARANCE).min(viewport.size.height * 0.5);
    Some(-(top + (viewport.size.height - top) * 0.3))
}

fn anchor_match(list: &ListState, item_ix: usize, offset: Pixels) {
    let start = ListOffset {
        item_ix,
        offset_in_item: px(0.),
    };
    list.pause_following_tail();
    list.scroll_to(start);
    if item_ix != 0 {
        list.scroll_by(offset);
        if list.logical_scroll_top().item_ix > item_ix {
            list.scroll_to(start);
        }
    }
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
    bar_offset: Pixels,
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
            bar_offset: px(0.),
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
        let (navigation, start) = self.search.navigation.refine(
            &self.search.results,
            &self.rows,
            self.list.logical_scroll_top().item_ix,
        );
        self.cancel_target_reveals();
        self.search.clear_results();
        cx.notify();
        if self.search.input.read(cx).value().is_empty() {
            return;
        }
        self.search.navigation = navigation;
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
                anchor_match(&self.list, item_ix, offset_in_item);
            }
            cx.notify();
        }
    }

    pub(crate) fn close_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.search.clear_results();
        self.search.open = false;
        self.search.bar_offset = px(0.);
        self.search.index = Index::default();
        self.focus.focus(window, cx);
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, size};

    #[test]
    fn revealing_a_match_never_invents_space_before_the_first_message() {
        let list = ListState::new(10, gpui::ListAlignment::Top, px(320.))
            .with_uniform_item_height(px(30.));
        for index in [0, 1, 2, 3, 9, 0] {
            anchor_match(&list, index, px(-85.));
            let top = list.logical_scroll_top();
            let gap = px(30.) * (index - top.item_ix) - top.offset_in_item;
            assert_eq!(gap, px(85.).min(px(30.) * index));
            assert!(top.offset_in_item >= px(0.));
        }
    }

    #[test]
    fn unmeasured_preceding_rows_never_scroll_the_requested_match_away() {
        let list = ListState::new(20, gpui::ListAlignment::Top, px(200.));
        anchor_match(&list, 5, px(-70.));
        let top = list.logical_scroll_top();
        assert_eq!(top.item_ix, 5);
        assert_eq!(top.offset_in_item, px(0.));
    }

    #[test]
    fn find_reveals_rows_covered_by_its_overlay_and_keeps_other_visible_rows_in_place() {
        let bounds = |top, height| Bounds::new(point(px(0.), px(top)), size(px(640.), px(height)));
        let viewport = bounds(0., 500.);
        assert_eq!(
            match_offset(viewport, Some(bounds(2., 35.))),
            Some(px(-192.))
        );
        assert_eq!(match_offset(viewport, Some(bounds(60., 48.))), None);
        assert_eq!(match_offset(viewport, Some(bounds(-40., 800.))), None);
        assert_eq!(
            match_offset(viewport, Some(bounds(560., 48.))),
            Some(px(-192.))
        );
        assert_eq!(match_offset(viewport, None), Some(px(-192.)));
    }
}
