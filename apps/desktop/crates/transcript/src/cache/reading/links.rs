use super::{Display, MessageKey, Position, SessionCache, Snapshot};
use crate::{TranscriptPane, model::History, quote::Quote};
use gpui::{Context, ListOffset, Pixels, px};
use std::{cell::Cell, ops::Range, rc::Rc, sync::Arc, time::Duration};

pub(crate) struct Jump {
    pub target: usize,
    pub passage: Option<Range<usize>>,
    pub align: Cell<bool>,
}

#[derive(Clone, Copy)]
pub(super) enum Movement {
    Scroll,
    Quote(usize, usize),
}

#[derive(Clone)]
pub(super) struct Reference {
    source: MessageKey,
    label: Range<usize>,
}

impl Display {
    pub(super) fn quote_position(&self, source: usize, index: usize) -> Option<Position> {
        let message = self.snapshot.messages.get(source)?;
        let link = message.links.get(index)?;
        Some(Position {
            message: self.snapshot.messages.get(link.target)?.key.clone()?,
            quote: message.key.clone().map(|source| Reference {
                source,
                label: link.label.clone(),
            }),
            row: None,
            offset: px(0.),
            pages_read: 0,
        })
    }
}

impl SessionCache {
    pub(super) fn live_quote(&self, history: &History) -> Option<Quote> {
        self.current()?;
        let position = &self.reader.resume.as_ref()?.position;
        let reference = position.quote.as_ref()?;
        let source = history
            .turns
            .iter()
            .find(|t| reference.source.matches(&t.item))?;
        if source.item.role != "user" || source.item.origin.is_some() {
            return None;
        }
        let (_, quote) = Quote::displayed_links(&source.item.text)
            .find(|(label, _)| *label == reference.label)?;
        let mut matches = history.turns.iter().filter(|t| quote.targets(&t.item));
        let item = &matches.next()?.item;
        (matches.next().is_none()
            && position.message.matches(item)
            && item
                .session_id
                .eq_ignore_ascii_case(&source.item.session_id))
        .then_some(quote)
    }

    pub(super) fn jump(
        &mut self,
        snapshot: &Arc<Snapshot>,
        index: usize,
        quote: usize,
    ) -> Option<Rc<Jump>> {
        if self.reader.cancelled || !Arc::ptr_eq(&self.display()?.snapshot, snapshot) {
            return None;
        }
        let link = snapshot.messages.get(index)?.links.get(quote)?;
        let display = self.display.as_mut()?;
        let target = link.target;
        let jump = Rc::new(Jump {
            target,
            passage: link.passage.clone(),
            align: Cell::new(true),
        });
        display.movement.set(Some(Movement::Quote(index, quote)));
        display.list.pause_following_tail();
        let viewport = display.list.viewport_bounds();
        if !display.list.bounds_for_item(target).is_some_and(|bounds| {
            bounds.top() >= viewport.top() && bounds.bottom() <= viewport.bottom()
        }) {
            display.list.scroll_to(ListOffset {
                item_ix: target,
                offset_in_item: px(0.),
            });
        }
        display.jump = Some(jump.clone());
        self.reader.restore_find = false;
        Some(jump)
    }
}

impl TranscriptPane {
    pub(crate) fn cached_quote(
        &mut self,
        snapshot: &Arc<Snapshot>,
        index: usize,
        quote: usize,
        cx: &mut Context<Self>,
    ) {
        if self.cached_display().is_none() {
            return;
        }
        let Some(cache) = self.cache.as_mut() else {
            return;
        };
        let Some(jump) = cache.jump(snapshot, index, quote) else {
            return;
        };
        let Some(display) = cache.display.as_mut() else {
            return;
        };
        display.clear = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(Duration::from_secs(2)).await;
            let _ = weak.update(cx, |pane, cx| {
                if let Some(display) = pane.cache.as_mut().and_then(|cache| cache.display.as_mut())
                    && display
                        .jump
                        .as_ref()
                        .is_some_and(|active| Rc::ptr_eq(active, &jump))
                {
                    display.jump = None;
                    cx.notify();
                }
            });
        }));
        cx.notify();
    }

    pub(crate) fn align_cached_quote(&self, jump: &Rc<Jump>, y: Pixels, cx: &mut Context<Self>) {
        let Some(display) = self.cached_display() else {
            return;
        };
        if !matches!(display.movement.get(), Some(Movement::Quote(..)))
            || display
                .jump
                .as_ref()
                .is_none_or(|current| !Rc::ptr_eq(jump, current))
        {
            return;
        }
        let viewport = display.list.viewport_bounds();
        if y >= viewport.top() && y + px(20.) <= viewport.bottom() {
            return;
        }
        let Some(bounds) = display.list.bounds_for_item(jump.target) else {
            return;
        };
        let offset = y - bounds.top() - viewport.size.height * 0.35;
        display.list.scroll_to(ListOffset {
            item_ix: jump.target,
            offset_in_item: offset.max(px(0.)),
        });
        cx.notify();
    }
}
