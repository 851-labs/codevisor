mod actions;
mod destinations;
mod dialogs;
mod drag;
mod menu;
mod profile;
mod roster;
mod view;

use crate::{
    BotEditorOptions, BotEvent,
    art::Artwork,
    conversation::Bot,
    editor::{Editor, Target},
    search::SearchMenu,
};
use desktop_core::Client;
use desktop_ui::run;
pub use destinations::BotDestination;
use gpui::{
    App, Context, EventEmitter, FocusHandle, ListAlignment, ListOffset, ListState, Task, Window, px,
};
use profile::{Preferences, Profile};
use roster::{Display, Roster, Row, Snapshot};
use std::{io, path::Path};
use uuid::Uuid;

/// Conversation list for the shell's Bots sidebar.
pub struct BotSidebar {
    client: Client,
    editor_options: BotEditorOptions,
    profile: Option<Profile>,
    loaded: bool,
    roster: Roster,
    display: Display,
    rows: Vec<Row>,
    list: ListState,
    focus: FocusHandle,
    search: Option<gpui::Entity<SearchMenu>>,
    art: Artwork,
    device: Uuid,
    loading: Option<Task<()>>,
    queued: bool,
    writing: bool,
    load_error: Option<String>,
    write_error: Option<String>,
}

impl EventEmitter<BotEvent> for BotSidebar {}

impl gpui::Focusable for BotSidebar {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl BotSidebar {
    pub fn new(client: Client, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self::start(client, None, cx)
    }

    /// Restores this machine's section disclosures and opens its last available bot
    /// once the first roster arrives, unless the shell already navigated.
    pub fn new_with_profile(
        client: Client,
        profile_dir: &Path,
        machine_id: &str,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let profile = Profile::open(profile_dir, machine_id, cx);
        Self::start(client, Some(profile), cx)
    }

    /// Call after closing the profile's sidebars on Delete App Data.
    pub fn reset_local(profile_dir: &Path, cx: &mut App) -> Task<io::Result<()>> {
        Profile::reset(profile_dir, None, cx)
    }

    /// Forget one disconnected machine without removing the others' preferences.
    pub fn reset_machine(
        profile_dir: &Path,
        machine_id: &str,
        cx: &mut App,
    ) -> Task<io::Result<()>> {
        Profile::reset(profile_dir, Some(machine_id), cx)
    }

    fn start(client: Client, profile: Option<Profile>, cx: &mut Context<Self>) -> Self {
        let mut sidebar = Self {
            art: Artwork::new(client.clone(), cx),
            client,
            editor_options: BotEditorOptions::default(),
            profile,
            loaded: false,
            roster: Roster::default(),
            display: Display::default(),
            rows: vec![],
            list: ListState::new(0, ListAlignment::Top, px(48.)),
            focus: cx.focus_handle(),
            search: None,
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
        let preferences = self
            .profile
            .as_ref()
            .filter(|_| !self.loaded)
            .map(Profile::read);
        self.queued = false;
        self.loading = Some(run(
            cx,
            async move {
                let roster = Roster::load(&client).await?;
                let preferences = match preferences {
                    Some(read) => read.await.ok(),
                    None => None,
                };
                Ok((roster, preferences))
            },
            |sidebar, result, cx| {
                sidebar.loading = None;
                match result {
                    Ok((roster, preferences)) => sidebar.receive(roster, preferences, cx),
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
        if !self.display.select(session_id) {
            return;
        }
        self.remember(false);
        self.rebuild(true, cx);
    }

    /// Applies to subsequently opened sheets.
    pub fn set_editor_options(&mut self, options: BotEditorOptions) {
        self.editor_options = options;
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

    pub fn fork_selected(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(bot) = self.selected().filter(|bot| !bot.is_archived) {
            self.edit(Target::Fork(bot.clone()), window, cx);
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

    fn receive(
        &mut self,
        roster: Snapshot,
        preferences: Option<Preferences>,
        cx: &mut Context<Self>,
    ) {
        let reveal = self.selected().is_none();
        self.load_error = self
            .roster
            .apply(roster)
            .err()
            .map(|error| format!("Couldn't refresh bot sections. {error}"));
        self.loaded = true;
        if let Some(search) = &self.search {
            let choices = self.roster.choices();
            if choices.is_empty() {
                self.search = None;
            } else {
                search.update(cx, |menu, cx| menu.replace(choices, cx));
            }
        }
        let restored = preferences.and_then(|prefs| self.display.restore(prefs, &self.roster));
        self.remember(self.load_error.is_none());
        self.rebuild(reveal, cx);
        if let Some(session) = restored {
            cx.emit(BotEvent::OpenSession(session));
        }
    }

    fn can_edit_sections(&self) -> bool {
        self.loaded && !self.writing && self.load_error.is_none()
    }

    fn remember(&mut self, sections_changed: bool) {
        let pruned = sections_changed && self.display.prune(&self.roster.sections);
        if let Some(profile) = &self.profile
            && (self.display.remember(&self.roster) || pruned)
        {
            profile.save(&self.display.preferences);
        }
    }

    fn toggle(&mut self, row: Row, cx: &mut Context<Self>) {
        self.display.toggle(row);
        if let Some(profile) = &self.profile {
            profile.save(&self.display.preferences);
        }
        self.rebuild(false, cx);
    }

    fn edit(&mut self, target: Target, window: &mut Window, cx: &mut Context<Self>) {
        let editor = Editor::open(
            self.client.clone(),
            self.editor_options.clone(),
            target,
            window,
            cx,
        );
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
