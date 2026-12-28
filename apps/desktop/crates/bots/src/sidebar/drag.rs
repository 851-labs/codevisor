mod geometry;
mod ghost;
#[cfg(all(test, feature = "ui-frames"))]
mod render_tests;
#[cfg(test)]
mod tests;

use super::{
    BotSidebar,
    roster::{BotDrop, Roster, Row},
};
use desktop_ui::sidebar_drag::Lift;
use geometry::{Layout, Proposal, Target};
use ghost::Ghost;
use gpui::{
    App, Bounds, Context, Div, Entity, MouseButton, MouseDownEvent, Pixels, Point, Stateful,
    WeakEntity, Window, WindowId, prelude::*,
};
use std::{
    cell::{Cell, OnceCell, RefCell},
    rc::{Rc, Weak},
};
use uuid::Uuid;

#[derive(Clone, PartialEq)]
pub(super) enum Item {
    Bot(String),
    Section(Uuid),
}

#[derive(Default)]
pub(super) struct Reorder {
    revision: Rc<()>,
    gesture: Gesture,
}

#[derive(Default)]
enum Gesture {
    #[default]
    Idle,
    Pressed(Press),
    Dragging(Weak<Lifted>),
}

struct Press {
    index: usize,
    item: Item,
    generation: Weak<()>,
    window: WindowId,
    point: Point<Pixels>,
    bounds: Bounds<Pixels>,
}

struct Lifted {
    source: Press,
    lift: Lift,
    frame: Cell<Option<Frame>>,
}

struct Drag {
    owner: WeakEntity<BotSidebar>,
    item: Item,
    index: usize,
    generation: Weak<()>,
    lifted: OnceCell<Rc<Lifted>>,
}

#[derive(Clone)]
pub(super) struct Frame {
    revision: Weak<()>,
    generation: Weak<()>,
    layout: Rc<RefCell<Layout>>,
    lifted: Option<usize>,
}

#[derive(Clone, Copy)]
pub(super) struct Handle<'a> {
    frame: &'a Frame,
    index: usize,
}

impl BotSidebar {
    pub(super) fn drag_frame(&self, window: &Window, cx: &App) -> Frame {
        let lifted = self.reorder.active().filter(|active| {
            cx.has_active_drag()
                && self.can_edit_sections()
                && active.source.current(window, &self.roster, &self.rows)
        });
        let frame = Frame {
            revision: Rc::downgrade(&self.reorder.revision),
            generation: Rc::downgrade(&self.generation),
            layout: Rc::default(),
            lifted: lifted.as_ref().map(|active| active.source.index),
        };
        if let Some(active) = lifted {
            active.frame.set(Some(frame.clone()));
        }
        frame
    }

    pub(super) fn draggable(
        &self,
        row: Stateful<Div>,
        item: Item,
        handle: Handle<'_>,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        if !self.can_edit_sections() {
            return row;
        }
        let index = handle.index;
        let frame = handle.frame.clone();
        let drag = Drag {
            owner: cx.weak_entity(),
            item: item.clone(),
            index,
            generation: frame.generation.clone(),
            lifted: OnceCell::new(),
        };
        row.when(frame.lifted == Some(index), |row| row.opacity(0.4))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |sidebar, event: &MouseDownEvent, window, cx| {
                    if !cx.has_active_drag()
                        && sidebar.can_activate(window, cx)
                        && frame.current(sidebar)
                    {
                        sidebar.reorder.gesture = frame.press(index, &item, event.position, window);
                    }
                }),
            )
            .on_drag(drag, Drag::start)
    }

    fn commit(&mut self, drag: &Drag, frame: &Frame, window: &mut Window, cx: &mut Context<Self>) {
        let Some(active) = drag.lifted.get() else {
            return;
        };
        if drag.owner != cx.weak_entity()
            || !self.reorder.owns(active)
            || !active.source.current(window, &self.roster, &self.rows)
            || !frame.current(self)
            || !self.can_activate(window, cx)
        {
            return;
        }
        self.reorder.gesture = Gesture::Idle;
        let Some(drop) = frame.proposal(&self.roster, active, window.mouse_position()) else {
            return;
        };
        match (&active.source.item, drop.target) {
            (Item::Bot(id), Target::Bot(target)) => {
                let placement = self.roster.placement(&self.rows, id, target);
                self.place(Some(id), placement, cx);
            }
            (Item::Section(id), Target::Section { anchor, after }) => {
                if let Some(index) = self.roster.section_index(*id, anchor, after) {
                    self.change_sections(None, self.roster.sections.reorder(*id, index), cx);
                }
            }
            _ => {}
        }
    }
}

impl Frame {
    pub(super) fn row(&self, index: usize) -> Handle<'_> {
        Handle { frame: self, index }
    }

    pub(super) fn route(&self, pane: Stateful<Div>, cx: &Context<BotSidebar>) -> Stateful<Div> {
        let frame = self.clone();
        let owner = cx.weak_entity();
        pane.on_drag_move::<Drag>(move |event, window, cx| {
            if !event.event.dragging() && event.drag(cx).owner == owner {
                cx.stop_active_drag(window);
            }
        })
        .on_drop(cx.listener(move |sidebar, drag: &Drag, window, cx| {
            sidebar.commit(drag, &frame, window, cx);
        }))
    }

    fn current(&self, sidebar: &BotSidebar) -> bool {
        self.revision.upgrade().is_some()
            && self.generation.upgrade().is_some()
            && sidebar.can_edit_sections()
    }

    fn press(&self, index: usize, item: &Item, point: Point<Pixels>, window: &Window) -> Gesture {
        let Some(bounds) = self.layout.borrow().pressed(index, point) else {
            return Gesture::Idle;
        };
        Gesture::Pressed(Press {
            index,
            item: item.clone(),
            generation: self.generation.clone(),
            window: window.window_handle().window_id(),
            point,
            bounds,
        })
    }

    fn proposal(&self, roster: &Roster, active: &Lifted, mouse: Point<Pixels>) -> Option<Proposal> {
        let source = &active.source;
        self.layout
            .borrow()
            .proposal(roster, source.index, &source.item, active.lift, mouse)
    }
}

impl Handle<'_> {
    pub(super) fn measure(self, row: Row, line: Div) -> Div {
        let layout = self.frame.layout.clone();
        let index = self.index;
        line.on_children_prepainted(move |children, window, _| {
            if let Some(&bounds) = children.last() {
                layout
                    .borrow_mut()
                    .measure(index, row, bounds, window.content_mask().bounds);
            }
        })
    }
}

impl Drag {
    fn start(
        &self,
        cursor_offset: Point<Pixels>,
        window: &mut Window,
        cx: &mut App,
    ) -> Entity<Ghost> {
        let _ = self.owner.update(cx, |sidebar, cx| {
            let Gesture::Pressed(source) = std::mem::take(&mut sidebar.reorder.gesture) else {
                return;
            };
            if self.generation.upgrade().is_none()
                || source.index != self.index
                || source.item != self.item
                || !source.current(window, &sidebar.roster, &sidebar.rows)
                || !sidebar.can_edit_sections()
                || !sidebar.can_activate(window, cx)
            {
                return;
            }
            let active = self.lifted.get_or_init(|| {
                Rc::new(Lifted {
                    lift: Lift::new(source.bounds, source.point, cursor_offset),
                    source,
                    frame: Cell::default(),
                })
            });
            sidebar.reorder.gesture = Gesture::Dragging(Rc::downgrade(active));
        });
        Ghost::new(self, window, cx)
    }
}

impl Press {
    fn current(&self, window: &Window, roster: &Roster, rows: &[Row]) -> bool {
        self.window == window.window_handle().window_id() && self.matches(roster, rows)
    }

    fn matches(&self, roster: &Roster, rows: &[Row]) -> bool {
        let Some(&row) = rows.get(self.index) else {
            return false;
        };
        self.generation.upgrade().is_some()
            && match &self.item {
                Item::Bot(key) => roster
                    .bot(row)
                    .is_some_and(|bot| !bot.is_archived && bot.matches(key)),
                Item::Section(id) => row == Row::Section(*id) && roster.sections.get(*id).is_some(),
            }
    }
}

impl Reorder {
    pub(super) fn rebuild(&mut self, roster: &Roster, rows: &[Row]) {
        self.revision = Rc::default();
        let current = match &self.gesture {
            Gesture::Idle => return,
            Gesture::Pressed(source) => source.matches(roster, rows),
            Gesture::Dragging(weak) => weak
                .upgrade()
                .is_some_and(|active| active.source.matches(roster, rows)),
        };
        if !current {
            self.gesture = Gesture::Idle;
        }
    }

    fn active(&self) -> Option<Rc<Lifted>> {
        let Gesture::Dragging(active) = &self.gesture else {
            return None;
        };
        active.upgrade()
    }

    fn owns(&self, lifted: &Rc<Lifted>) -> bool {
        self.active()
            .is_some_and(|active| Rc::ptr_eq(&active, lifted))
    }
}
