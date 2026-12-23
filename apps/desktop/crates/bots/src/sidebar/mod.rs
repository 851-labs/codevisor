mod actions;
mod dialogs;
mod drag;
mod menu;
mod roster;
mod view;

use crate::{
    BotEvent,
    art::Artwork,
    conversation::Bot,
    editor::{Editor, Target},
};
use desktop_core::Client;
use desktop_ui::run;
use gpui::{
    Context, EventEmitter, FocusHandle, ListAlignment, ListOffset, ListState, Task, Window, px,
};
use roster::{Display, Roster, Row};
use uuid::Uuid;

/// Conversation list for the shell's Bots sidebar.
pub struct BotSidebar {
    client: Client,
    roster: Roster,
    display: Display,
    rows: Vec<Row>,
    list: ListState,
    focus: FocusHandle,
    art: Artwork,
    device: Uuid,
    loading: Option<Task<()>>,
    queued: bool,
    writing: bool,
    load_error: Option<String>,
    write_error: Option<String>,
}

impl EventEmitter<BotEvent> for BotSidebar {}

impl BotSidebar {
    pub fn new(client: Client, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut sidebar = Self {
            art: Artwork::new(client.clone(), cx),
            client,
            roster: Roster::default(),
            display: Display::default(),
            rows: vec![],
            list: ListState::new(0, ListAlignment::Top, px(48.)),
            focus: cx.focus_handle(),
            device: Uuid::new_v4(),
            loading: None,
            queued: false,
            writing: false,
            load_error: None,
            write_error: None,
        };
        sidebar.refresh(cx);
        sidebar
    }

    /// Call on bot, navigation, and bot-section sync invalidations.
    /// Coalesce bursts without losing an invalidation during an in-flight read.
    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        if self.loading.is_some() || self.writing {
            self.queued = true;
            return;
        }
        let client = self.client.clone();
        self.queued = false;
        self.loading = Some(run(
            cx,
            async move { Roster::load(&client).await },
            |sidebar, result, cx| {
                sidebar.loading = None;
                match result {
                    Ok(roster) => {
                        let reveal = sidebar.selected().is_none();
                        sidebar.roster = roster;
                        sidebar.load_error = None;
                        sidebar.rebuild(reveal, cx);
                    }
                    Err(error) => sidebar.load_error = Some(error.to_string()),
                }
                if sidebar.queued {
                    sidebar.refresh(cx);
                }
            },
        ));
    }

    /// Reflect navigation initiated by the shell, without re-emitting an open request.
    pub fn set_selected_session(&mut self, session_id: Option<String>, cx: &mut Context<Self>) {
        if self.display.selected == session_id {
            return;
        }
        self.display.selected = session_id;
        self.rebuild(true, cx);
    }

    /// Present the same New Bot sheet as discovery.
    pub fn new_bot(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.edit(Target::Create, window, cx);
    }

    pub fn edit_selected(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(bot) = self.selected().filter(|bot| !bot.is_archived) {
            self.edit(Target::Edit(bot.clone()), window, cx);
        }
    }

    pub fn archive_selected(&mut self, cx: &mut Context<Self>) {
        if let Some(bot) = self.selected().filter(|bot| !bot.is_archived) {
            self.archive(bot.clone(), true, cx);
        }
    }

    /// Step through visible conversations with the shell's previous/next commands.
    pub fn step(&mut self, offset: isize, cx: &mut Context<Self>) {
        if let Some(session) = self.roster.step(&self.rows, &self.display, offset) {
            self.open(Some(session), cx);
        }
    }

    fn selected(&self) -> Option<&Bot> {
        self.roster.by_session(self.display.selected.as_deref()?)
    }

    fn edit(&mut self, target: Target, window: &mut Window, cx: &mut Context<Self>) {
        let editor = Editor::open(self.client.clone(), target, window, cx);
        cx.subscribe(&editor, |sidebar, _, event: &BotEvent, cx| {
            match event {
                BotEvent::Changed => sidebar.reload_after_write(cx),
                BotEvent::OpenSession(id) => sidebar.set_selected_session(Some(id.clone()), cx),
                BotEvent::Home => sidebar.set_selected_session(None, cx),
            }
            cx.emit(event.clone());
        })
        .detach();
    }

    fn reload_after_write(&mut self, cx: &mut Context<Self>) {
        // Drop the stale request before it can overwrite a completed edit.
        self.loading = None;
        self.refresh(cx);
    }

    fn open(&mut self, session: Option<String>, cx: &mut Context<Self>) {
        self.set_selected_session(session.clone(), cx);
        cx.emit(session.map_or(BotEvent::Home, BotEvent::OpenSession));
    }

    fn rebuild(&mut self, reveal: bool, cx: &mut Context<Self>) {
        let rows = self.roster.rows(&self.display);
        if rows != self.rows {
            let prefix = self
                .rows
                .iter()
                .zip(&rows)
                .take_while(|(a, b)| a == b)
                .count();
            let suffix = self.rows[prefix..]
                .iter()
                .rev()
                .zip(rows[prefix..].iter().rev())
                .take_while(|(a, b)| a == b)
                .count();
            self.list.splice(
                prefix..self.rows.len() - suffix,
                rows.len() - prefix - suffix,
            );
            self.rows = rows;
        }
        if reveal
            && let Some(index) = self.rows.iter().position(|&row| {
                self.roster
                    .bot(row)
                    .is_some_and(|bot| self.display.selected(bot))
            })
        {
            if self.list.bounds_for_item(index).is_none() {
                self.list.scroll_to(ListOffset {
                    item_ix: index,
                    offset_in_item: px(0.),
                });
            } else {
                self.list.scroll_to_reveal_item(index);
            }
        }
        cx.notify();
    }
}
