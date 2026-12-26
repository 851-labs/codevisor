use super::{Entry, SessionCache, Snapshot};
mod links;
pub(crate) use links::Jump;
use links::{Movement, Reference};
#[cfg(test)]
mod tests;
use crate::{
    TranscriptPane,
    api::Item,
    feed::Request,
    find_index::Bookmark,
    model::History,
    rows::{Kind, Line},
};
use gpui::{Context, FollowMode, ListAlignment, ListOffset, ListState, Pixels, px};
use std::{
    cell::Cell,
    rc::{Rc, Weak},
    sync::Arc,
};

const EXTRA_PAGES: usize = 8;

#[derive(Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub(super) struct MessageKey {
    id: Box<str>,
    sequence: u64,
}

impl MessageKey {
    pub(super) fn new(item: &Item) -> Option<Self> {
        (1..=256).contains(&item.id.len()).then(|| Self {
            id: item.id.as_str().into(),
            sequence: item.sequence,
        })
    }

    pub(super) fn len(&self) -> usize {
        self.id.len()
    }

    fn matches(&self, item: &Item) -> bool {
        item.sequence == self.sequence && item.id == self.id.as_ref()
    }
}

#[derive(Clone)]
struct Position {
    message: MessageKey,
    quote: Option<Reference>,
    row: Option<Box<str>>,
    offset: Pixels,
    pages_read: usize,
}

impl Position {
    fn capture(list: &ListState, rows: &[Line], pages_read: usize) -> Option<Self> {
        if list.is_following_tail() {
            return None;
        }
        let top = list.logical_scroll_top();
        let (distance, row) =
            rows.get(top.item_ix..)?
                .iter()
                .enumerate()
                .find_map(|(i, line)| {
                    let row = line.message()?;
                    (row.kind != Kind::Older).then_some((i, row))
                })?;
        if row.id.len() > 512 {
            return None;
        }
        Some(Self {
            message: MessageKey::new(&row.turn.item)?,
            quote: None,
            pages_read,
            row: Some(row.id.as_str().into()),
            offset: if distance == 0 {
                top.offset_in_item
            } else {
                px(0.)
            },
        })
    }

    fn locate(&self, rows: &[Line]) -> Option<ListOffset> {
        let mut first = None;
        for (index, line) in rows.iter().enumerate() {
            let Some(row) = line.message() else { continue };
            if row.kind == Kind::Older || !self.message.matches(&row.turn.item) {
                continue;
            }
            first.get_or_insert(ListOffset {
                item_ix: index,
                offset_in_item: px(0.),
            });
            if self.row.as_deref() == Some(row.id.as_str()) {
                return Some(ListOffset {
                    item_ix: index,
                    offset_in_item: self.offset,
                });
            }
        }
        first
    }
}

#[derive(Default)]
pub(super) struct Saved {
    owner: Weak<()>,
    position: Option<Position>,
    find: Option<Bookmark>,
}

struct Resume {
    position: Position,
    remaining: usize,
    oldest: Option<u64>,
    waiting: Option<String>,
}

impl Resume {
    fn new(position: Position) -> Self {
        Self {
            remaining: position.pages_read.saturating_add(EXTRA_PAGES),
            position,
            oldest: None,
            waiting: None,
        }
    }

    fn next(&mut self, history: &History) -> Option<Request> {
        let cursor = history.before.as_ref()?;
        let oldest = history.turns.first()?.item.sequence;
        if self.remaining == 0
            || cursor.trim().is_empty()
            || self.oldest.is_some_and(|previous| oldest >= previous)
            || self.position.message.sequence >= oldest
        {
            return None;
        }
        self.remaining -= 1;
        self.oldest = Some(oldest);
        self.waiting = Some(cursor.clone());
        Some(Request::Older(cursor.clone()))
    }
}

#[derive(Default)]
pub(super) struct Reader {
    token: Rc<()>,
    pages_read: usize,
    resume: Option<Resume>,
    cancelled: bool,
    restore_find: bool,
}

impl Reader {
    pub(super) fn open(&mut self, entry: &Entry) {
        let mut place = entry.place.borrow_mut();
        place.owner = Rc::downgrade(&self.token);
        if !self.cancelled {
            self.resume = place.position.clone().map(Resume::new);
            self.restore_find = place.find.is_some();
        }
    }

    pub(super) fn preview(&self, snapshot: Arc<Snapshot>) -> Display {
        let list = ListState::new(snapshot.messages.len(), ListAlignment::Top, px(320.));
        list.set_follow_mode(FollowMode::Tail);
        if let Some(position) = self.resume.as_ref().map(|resume| &resume.position)
            && let Some(index) = snapshot
                .messages
                .iter()
                .position(|message| message.key.as_ref() == Some(&position.message))
        {
            list.scroll_to(ListOffset {
                item_ix: index,
                offset_in_item: if position.row.is_none() {
                    position.offset
                } else {
                    px(0.)
                },
            });
        }
        let movement = Rc::new(Cell::new(None));
        let observed = movement.clone();
        list.set_scroll_handler(move |_, _, _| observed.set(Some(Movement::Scroll)));
        Display {
            snapshot,
            list,
            movement,
            jump: None,
            clear: None,
        }
    }
}

pub(crate) struct Display {
    pub snapshot: Arc<Snapshot>,
    pub list: ListState,
    movement: Rc<Cell<Option<Movement>>>,
    pub jump: Option<Rc<Jump>>,
    clear: Option<gpui::Task<()>>,
}

impl Display {
    fn position(&self) -> Option<Position> {
        if let Some(Movement::Quote(source, link)) = self.movement.get() {
            return self.quote_position(source, link);
        }
        if self.list.is_following_tail() {
            return None;
        }
        let top = self.list.logical_scroll_top();
        let message = self.snapshot.messages.get(top.item_ix)?.key.clone()?;
        Some(Position {
            message,
            quote: None,
            row: None,
            pages_read: 0,
            offset: top.offset_in_item,
        })
    }
}

impl SessionCache {
    fn cancel_restore(&mut self) {
        self.reader.resume = None;
        self.reader.restore_find = false;
        self.reader.cancelled = true;
    }

    pub(crate) fn follow_latest(&mut self) {
        self.cancel_restore();
        if let Some(entry) = self.current() {
            entry.place.borrow_mut().position = None;
        }
        if let Some(display) = &mut self.display {
            display.jump = None;
            display.clear = None;
            display.list.set_follow_mode(FollowMode::Tail);
        }
    }

    pub(super) fn current(&self) -> Option<Rc<Entry>> {
        let entry = self.entry.as_ref()?.upgrade()?;
        let token = entry.place.borrow().owner.upgrade()?;
        Rc::ptr_eq(&token, &self.reader.token).then_some(entry)
    }

    pub(super) fn can_preview(&self) -> bool {
        !self.reader.cancelled && self.display.is_none()
    }

    pub(super) fn finish_preview(&mut self) {
        if let Some(display) = self.display.take()
            && !self.reader.cancelled
            && (display.movement.get().is_some()
                || (self.reader.resume.is_none() && !display.list.is_following_tail()))
            && let Some(entry) = self.current()
        {
            let position = display.position();
            entry.place.borrow_mut().position = position.clone();
            self.reader.resume = position.map(Resume::new);
        }
    }

    fn remember(&self, list: &ListState, rows: &[Line]) {
        if self.reader.resume.is_none()
            && let Some(entry) = self.current()
        {
            entry.place.borrow_mut().position =
                Position::capture(list, rows, self.reader.pages_read);
        }
    }

    fn remember_find(&self, bookmark: impl FnOnce() -> Option<Bookmark>) {
        if !self.reader.restore_find
            && let Some(entry) = self.current()
            && entry.kind == super::Kind::Archive
        {
            entry.place.borrow_mut().find = bookmark();
        }
    }

    pub(crate) fn take_find(&mut self) -> Option<Bookmark> {
        if !self.reader.restore_find || self.reader.resume.is_some() {
            return None;
        }
        self.reader.restore_find = false;
        self.current()?.place.borrow().find.clone()
    }

    fn restore_position(
        &mut self,
        list: &ListState,
        rows: &[Line],
        history: &History,
    ) -> Option<Request> {
        let mut resume = self.reader.resume.take()?;
        self.current()?;
        if !list.is_following_tail() {
            return None;
        }
        if let Some(top) = resume.position.locate(rows) {
            list.scroll_to(top);
            return None;
        }
        if resume.waiting.is_some() {
            self.reader.resume = Some(resume);
            return None;
        }
        let request = resume.next(history)?;
        self.reader.resume = Some(resume);
        Some(request)
    }

    fn loaded(&mut self, request: &Request, before: Option<&str>, failed: bool) {
        let Request::Older(cursor) = request else {
            return;
        };
        let advanced = !failed && before != Some(cursor);
        if advanced {
            self.reader.pages_read = self.reader.pages_read.saturating_add(1);
        }
        if let Some(resume) = &mut self.reader.resume
            && resume.waiting.as_ref() == Some(cursor)
        {
            if advanced {
                resume.waiting = None;
            } else {
                self.reader.resume = None;
            }
        }
    }
}

impl Drop for SessionCache {
    fn drop(&mut self) {
        self.finish_preview();
    }
}

impl TranscriptPane {
    pub(crate) fn remember_position(&self, cx: &gpui::App) {
        if self.ready
            && let Some(cache) = &self.cache
        {
            cache.remember(&self.list, &self.rows);
            cache.remember_find(|| self.search.bookmark(cx));
        }
    }

    pub(crate) fn cancel_position_restore(&mut self) {
        self.quote.cancel_cached();
        if let Some(cache) = &mut self.cache {
            cache.cancel_restore();
        }
    }

    pub(crate) fn restore_position(&mut self, cx: &mut Context<Self>) {
        let history = self
            .conversation
            .as_ref()
            .map_or(&self.history, |c| &c.log.messages);
        if self.list.is_following_tail()
            && let Some(quote) = self
                .cache
                .as_ref()
                .and_then(|cache| cache.live_quote(history))
        {
            self.quote = crate::quote::Reveal::cached(quote);
        }
        if let Some(cache) = &mut self.cache
            && let Some(request) = cache.restore_position(&self.list, &self.rows, history)
        {
            if self.errors.contains_key(&request) {
                self.cancel_position_restore();
            } else {
                self.load(request, cx);
            }
        }
    }

    pub(crate) fn position_page_loaded(&mut self, request: &Request, cx: &mut Context<Self>) {
        let before = self.visible_history().before.clone();
        if let Some(cache) = &mut self.cache {
            cache.loaded(
                request,
                before.as_deref(),
                self.errors.contains_key(request),
            );
            self.restore_position(cx);
        }
    }
}
