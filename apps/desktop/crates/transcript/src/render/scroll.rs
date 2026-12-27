use crate::{
    TranscriptPane,
    rows::{EarlierHistory, Kind},
};
use desktop_ui::{icon, row};
use gpui::{
    App, Context, Div, FollowMode, FontWeight, ListOffset, ListState, Pixels, Role, Stateful,
    prelude::*, px,
};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;
use std::{ops::Range, sync::Arc};

#[cfg(test)]
mod tests;

const RECENT_OFFSET: f32 = 120.;

#[derive(Default, PartialEq)]
pub(crate) enum EarlierSteps {
    #[default]
    Hidden,
    Visible(Arc<EarlierHistory>),
    Restoring {
        recent: String,
        offset: Pixels,
    },
}

impl TranscriptPane {
    pub fn follow_latest(&mut self, cx: &mut Context<Self>) {
        if let Some(cache) = &mut self.cache {
            cache.follow_latest();
        }
        self.search.cancel_reveal();
        self.quote = Default::default();
        self.tool_reveal = None;
        self.earlier_steps = EarlierSteps::Hidden;
        self.list.set_follow_mode(FollowMode::Tail);
        cx.notify();
    }

    pub(super) fn scroll_controls(&self, area: Div, cx: &mut Context<Self>) -> Div {
        let pane = cx.weak_entity();
        let jump = self.show_jump();
        let area = area.on_children_prepainted(move |_, _, cx| {
            let pane = pane.clone();
            cx.defer(move |cx| {
                let _ = pane.update(cx, |pane, cx| pane.sync_scroll_controls(jump, cx));
            });
        });
        if !jump && !matches!(self.earlier_steps, EarlierSteps::Visible(_)) {
            return area;
        }
        let mut controls = row()
            .absolute()
            .bottom(px(8.))
            .w_full()
            .justify_center()
            .gap(px(6.));
        if let EarlierSteps::Visible(target) = &self.earlier_steps {
            let key = target.key.clone();
            controls = controls.child(
                scroll_button("collapse-steps", "Collapse earlier steps", cx)
                    .aria_expanded(true)
                    .px(px(12.))
                    .gap(px(6.))
                    .text_size(px(12.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(cx.theme().muted_foreground)
                    .child(icon(IconName::FoldVertical, 12.))
                    .child("Collapse steps")
                    .on_click(cx.listener(move |pane, _, _, cx| pane.collapse_steps(&key, cx))),
            );
        }
        if jump {
            controls = controls.child(
                desktop_ui::material::toolbar_surface(
                    scroll_button("jump-to-latest", "Scroll to bottom", cx),
                    None,
                    cx,
                )
                .size(px(26.))
                .text_color(desktop_ui::material::label(cx).opacity(0.55))
                .border_color(desktop_ui::material::toolbar_rim(cx))
                .bg(cx.theme().background.opacity(0.94))
                .child(
                    desktop_ui::system_icon("arrow.down", IconName::ArrowDown, 16)
                        .points(12)
                        .weight(FontWeight::SEMIBOLD),
                )
                .on_click(cx.listener(|pane, _, _, cx| pane.follow_latest(cx))),
            );
        }
        area.child(controls)
    }

    fn show_jump(&self) -> bool {
        !self.list.is_following_tail() && !self.rows.is_empty()
    }

    fn sync_scroll_controls(&mut self, jump: bool, cx: &mut Context<Self>) {
        if self.correct_cached_quote() {
            cx.notify();
            return;
        }
        self.prefetch_earlier(cx);
        if let EarlierSteps::Restoring { recent, offset } = &self.earlier_steps
            && let Some(current) = self.row_offset(recent)
        {
            self.list.scroll_by(current - *offset);
        }
        let next = self
            .visible_history_target()
            .map_or(EarlierSteps::Hidden, EarlierSteps::Visible);
        if self.earlier_steps == next && self.show_jump() == jump {
            return;
        }
        self.earlier_steps = next;
        cx.notify();
    }

    fn collapse_steps(&mut self, key: &str, cx: &mut Context<Self>) {
        let Some(target) = self.visible_history_target().filter(|t| t.key == key) else {
            return;
        };
        let offset = recent_offset(
            self.row_offset(&target.recent),
            self.list.viewport_bounds().size.height,
        );
        if !self.disclosure.collapse(&target) {
            return;
        }
        self.earlier_steps = EarlierSteps::Restoring {
            recent: target.recent.clone(),
            offset,
        };
        self.list.pause_following_tail();
        self.project(cx);
        if let Some((index, toggle)) = self
            .rows
            .iter()
            .enumerate()
            .find(|(_, line)| line.id() == key)
            && let Some(row) = toggle.message()
            && matches!(row.kind, Kind::EarlierSteps(_))
        {
            anchor_recent(
                &self.list,
                index,
                px(row.gap + super::worked::TOGGLE_HEIGHT),
                offset,
            );
        }
    }

    fn row_offset(&self, id: &str) -> Option<Pixels> {
        let index = self.rows.iter().position(|line| line.id() == id)?;
        Some(self.list.bounds_for_item(index)?.top() - self.list.viewport_bounds().top())
    }

    fn visible_history_target(&self) -> Option<Arc<EarlierHistory>> {
        if !self.ready || self.disclosure.tools.is_empty() {
            return None;
        }
        let viewport = self.list.viewport_bounds();
        let first = self.list.logical_scroll_top().item_ix;
        let measured = self
            .rows
            .iter()
            .enumerate()
            .skip(first)
            .map_while(|(index, line)| {
                let bounds = self.list.bounds_for_item(index)?;
                let history = line.message().and_then(|row| row.earlier_history.as_ref());
                Some((bounds.top()..bounds.bottom(), history))
            });
        first_visible_history(viewport.top()..viewport.bottom(), measured).cloned()
    }
}

fn scroll_button(id: &'static str, label: &'static str, cx: &App) -> Stateful<Div> {
    row()
        .id(id)
        .role(Role::Button)
        .aria_label(label)
        .tooltip(move |window, cx| Tooltip::new(label).build(window, cx))
        .h(px(30.))
        .justify_center()
        .rounded_full()
        .bg(cx.theme().background)
        .shadow_sm()
        .border_1()
        .border_color(cx.theme().border)
        .cursor_pointer()
        .hover(|s| s.bg(cx.theme().accent))
}

fn first_visible_history<'a>(
    viewport: Range<Pixels>,
    rows: impl Iterator<Item = (Range<Pixels>, Option<&'a Arc<EarlierHistory>>)>,
) -> Option<&'a Arc<EarlierHistory>> {
    if viewport.is_empty() {
        return None;
    }
    rows.take_while(|(bounds, _)| bounds.start <= viewport.end)
        .filter(|(bounds, _)| bounds.end > viewport.start)
        .find_map(|(_, target)| target)
}

fn recent_offset(offset: Option<Pixels>, height: Pixels) -> Pixels {
    offset
        .filter(|value| (px(0.)..=height).contains(value))
        .unwrap_or(px(RECENT_OFFSET))
}

fn anchor_recent(list: &ListState, index: usize, toggle_height: Pixels, offset: Pixels) {
    let distance = toggle_height - offset;
    if offset == px(0.) {
        list.scroll_to(ListOffset {
            item_ix: index + 1,
            offset_in_item: px(0.),
        });
        return;
    }
    list.scroll_to(ListOffset {
        item_ix: index,
        offset_in_item: distance.max(px(0.)),
    });
    list.scroll_by(distance.min(px(0.)));
}
