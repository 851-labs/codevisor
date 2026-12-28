use super::super::{
    activity::LeadingIcon,
    rows::{LEADING, Label},
    workspace::Subtitle,
};
use super::{Desk, Id, Regions, Target, regions::Entry};
use desktop_ui::sidebar_drag::{Cancellation, Lift};
use gpui::{
    App, Context, Div, EntityId, FontWeight, MouseButton, Pixels, Point, Render, ScrollHandle,
    Stateful, WeakEntity, Window, canvas, div, prelude::*, px,
};
use std::{
    cell::{OnceCell, RefCell},
    rc::{Rc, Weak},
};

#[derive(Default)]
struct Current {
    regions: Rc<Regions>,
    press: Option<(Target, Point<Pixels>)>,
    active: Weak<Started>,
}

#[derive(Default, Clone)]
pub(in crate::desk::sidebar) struct Surface(Rc<RefCell<Current>>);

impl Surface {
    pub(in crate::desk::sidebar) fn install(&self, regions: Regions) {
        let mut state = self.0.borrow_mut();
        if state.active.strong_count() != 0 && !state.regions.same_layout(&regions) {
            state.active = Weak::new();
        }
        state.regions = Rc::new(regions);
    }

    fn start(
        &self,
        target: &Target,
        scroll: &ScrollHandle,
        cursor: Point<Pixels>,
    ) -> Option<Rc<Started>> {
        let mut state = self.0.borrow_mut();
        let (source, frame) = state.regions.source(target, scroll)?;
        let press = state
            .press
            .take()
            .filter(|(pressed, _)| pressed == target)
            .map_or(frame.origin + cursor, |(_, point)| point);
        let active = Rc::new(Started {
            source,
            lift: Lift::new(frame, press, cursor),
        });
        state.active = Rc::downgrade(&active);
        Some(active)
    }

    fn moving(&self, target: &Target) -> bool {
        self.0
            .borrow()
            .active
            .upgrade()
            .is_some_and(|s| &s.source.target == target)
    }
}

struct Started {
    source: Entry,
    lift: Lift,
}

#[derive(Clone)]
pub(in crate::desk::sidebar) enum Caption {
    Title(String),
    Workspace {
        title: String,
        subtitle: Subtitle,
        mark: LeadingIcon<String>,
    },
}

impl From<String> for Caption {
    fn from(value: String) -> Self {
        Self::Title(value)
    }
}

struct Drag {
    owner: EntityId,
    target: Target,
    caption: Caption,
    started: OnceCell<Rc<Started>>,
}

struct Preview {
    _cancel: Cancellation,
    desk: WeakEntity<Desk>,
    started: Option<Rc<Started>>,
    caption: Caption,
    surface: Surface,
    scroll: ScrollHandle,
}

impl Preview {
    fn label(&self, source: &Entry, cx: &App) -> gpui::AnyElement {
        let (title, subtitle, icon) = match &self.caption {
            Caption::Workspace {
                title,
                subtitle,
                mark,
            } => (title, Some(subtitle.clone()), Some(mark.render(cx))),
            Caption::Title(title) => {
                let icon = source.row.as_ref().and_then(|row| {
                    let host = self.desk.upgrade()?;
                    let owner = host.read(cx).sidebar_desk(row.at.connection, cx)?;
                    let pane = owner.nav.pane(row.pane_id()?)?;
                    Some(owner.pane_icon(pane, LEADING.glyph.into(), cx))
                });
                (title, None, icon)
            }
        };
        if let Some(icon) = icon {
            Label {
                title,
                subtitle,
                ..Default::default()
            }
            .render("sidebar-drag-label".into(), false, icon, cx)
            .w_full()
            .into_any_element()
        } else {
            div()
                .w_full()
                .px(px(12.))
                .truncate()
                .text_size(px(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .child(title.clone())
                .into_any_element()
        }
    }
}

impl Render for Preview {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(start) = &self.started else {
            return div();
        };
        if !self.surface.moving(&start.source.target) {
            return div();
        }
        let mouse = window.mouse_position();
        let center = start.lift.bounds(mouse).center();
        let bounds = self.scroll.bounds();
        let regions = self.surface.0.borrow().regions.clone();
        let cue = bounds
            .contains(&mouse)
            .then(|| regions.placement(&start.source, center, &self.scroll))
            .flatten()
            .map(|placement| placement.cue);
        div()
            .child(
                start
                    .lift
                    .ghost(mouse, cx)
                    .flex()
                    .items_center()
                    .child(self.label(&start.source, cx)),
            )
            .when_some(cue, |d, cue| {
                d.child(
                    canvas(
                        |_, _, _| (),
                        move |_, _, window, cx| cue.paint(bounds, window, cx),
                    )
                    .absolute(),
                )
            })
    }
}

impl Desk {
    pub(in crate::desk::sidebar) fn draggable(
        &self,
        element: Stateful<Div>,
        target: Target,
        caption: impl Into<Caption>,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        if matches!(target, Target::Header(Id::List | Id::Pinned))
            || !self.editable() && !target.is_tab()
        {
            return element;
        }
        let owner = cx.entity_id();
        let desk = cx.weak_entity();
        let surface = self.sections.drag.clone();
        let scroll = self.sections.scroll.clone();
        let pressed = surface.clone();
        let origin = target.clone();
        let moving = cx.has_active_drag() && surface.moving(&target);
        element
            .when(moving, |row| row.opacity(0.4))
            .on_mouse_down(MouseButton::Left, move |event, _, _| {
                pressed.0.borrow_mut().press = Some((origin.clone(), event.position));
            })
            .on_drag(
                Drag {
                    owner,
                    target,
                    caption: caption.into(),
                    started: OnceCell::new(),
                },
                move |drag, cursor, window, cx| {
                    let started = surface.start(&drag.target, &scroll, cursor);
                    if let Some(start) = &started {
                        let _ = drag.started.set(start.clone());
                    }
                    let weak = started.as_ref().map(Rc::downgrade).unwrap_or_default();
                    cx.new(|cx| Preview {
                        _cancel: Cancellation::observe(window, cx, weak),
                        desk: desk.clone(),
                        started,
                        caption: drag.caption.clone(),
                        surface: surface.clone(),
                        scroll: scroll.clone(),
                    })
                },
            )
    }

    pub(in crate::desk::sidebar) fn drop_area(
        &self,
        sidebar: Stateful<Div>,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        sidebar.on_drop(cx.listener(|desk, drag: &Drag, window, cx| {
            if drag.owner != cx.entity_id() {
                return;
            }
            let Some(start) = drag.started.get() else {
                return;
            };
            let surface = &desk.sections.drag;
            if !surface.moving(&drag.target)
                || !desk
                    .sections
                    .scroll
                    .bounds()
                    .contains(&window.mouse_position())
            {
                return;
            }
            let regions = surface.0.borrow().regions.clone();
            let center = start.lift.bounds(window.mouse_position()).center();
            if let Some(placement) = regions.placement(&start.source, center, &desk.sections.scroll)
            {
                desk.drop_row(&start.source, &placement, window, cx);
            }
        }))
    }
}
