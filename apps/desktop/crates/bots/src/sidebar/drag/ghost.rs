use super::{BotSidebar, Drag, Lifted, Row};
use crate::sidebar::view::section_title;
use desktop_ui::sidebar_drag::Cancellation;
use gpui::{App, Context, Div, Entity, Render, WeakEntity, Window, canvas, div, prelude::*, px};
use std::rc::{Rc, Weak};

pub(super) struct Ghost {
    owner: WeakEntity<BotSidebar>,
    lifted: Weak<Lifted>,
    _cancel: Cancellation,
}

impl Ghost {
    pub fn new(drag: &Drag, window: &mut Window, cx: &mut App) -> Entity<Self> {
        let lifted = drag.lifted.get().map(Rc::downgrade).unwrap_or_default();
        cx.new(|cx| Self {
            owner: drag.owner.clone(),
            _cancel: Cancellation::observe(window, cx, lifted.clone()),
            lifted,
        })
    }
}

impl Render for Ghost {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(active) = self.lifted.upgrade() else {
            return div();
        };
        if active.source.window != window.window_handle().window_id() {
            return div();
        }
        let Some(frame) = active.frame.take() else {
            return div();
        };
        let mouse = window.mouse_position();
        let row = self.owner.update(cx, |sidebar, cx| {
            if !frame.current(sidebar) || !sidebar.reorder.owns(&active) {
                return None;
            }
            let kind = *sidebar.rows.get(active.source.index)?;
            let content = sidebar.ghost_row(kind, cx)?;
            let proposal = frame.proposal(&sidebar.roster, &active, mouse);
            Some((content, proposal))
        });
        let Ok(Some((content, proposal))) = row else {
            return div();
        };
        let ghost = active
            .lift
            .ghost(mouse, cx)
            .id("bot-reorder-ghost")
            .text_size(px(13.))
            .child(content);
        div()
            .relative()
            .child(ghost)
            .when_some(proposal, |layer, drop| {
                layer.child(
                    canvas(
                        |_, _, _| (),
                        move |_, _, window, cx| drop.cue.paint(drop.viewport, window, cx),
                    )
                    .absolute()
                    .inset_0(),
                )
            })
    }
}

impl BotSidebar {
    fn ghost_row(&self, kind: Row, cx: &mut App) -> Option<Div> {
        match kind {
            Row::Bot(i) => {
                let c = self.roster.conversations.get(i)?;
                let machine = &self.server(&c.bot.server_id)?.label;
                Some(self.conversation_line(c, machine, false, cx))
            }
            Row::Section(id) => Some(section_title(&self.roster.sections.get(id)?.name, cx)),
            Row::Archived | Row::Saved(..) => None,
        }
    }
}
