use super::{BotSidebar, roster::Roster};
use crate::{
    art::Artwork,
    avatar::{avatar, symbol},
    conversation::{Bot, qualified, valid_id},
    search::{Choice, Kind, Picked, SearchMenu},
};
use desktop_core::ConnectionId;
use gpui::{App, Context, Div, KeyDownEvent, Window, div, prelude::*, px};
use gpui_component::{
    Sizable,
    button::{Button, ButtonVariants},
    popover::Popover,
};
use gpui_kit_assets::IconName;

pub struct BotDestination<'a> {
    pub machine_id: &'a str,
    pub machine_name: &'a str,
    pub connection: ConnectionId,
    pub is_archived: bool,
    pub id: &'a str,
    pub name: &'a str,
    pub session_id: &'a str,
}

#[derive(Clone, Debug, Eq, PartialEq, Hash)]
pub struct BotIdentity {
    pub machine_id: String,
    pub connection: ConnectionId,
    pub id: String,
    pub session_id: String,
}

impl BotDestination<'_> {
    pub fn identity(&self) -> BotIdentity {
        BotIdentity {
            machine_id: self.machine_id.to_owned(),
            connection: self.connection,
            id: self.id.to_owned(),
            session_id: self.session_id.to_owned(),
        }
    }
}

pub(super) struct PendingOpen {
    origin: super::Origin,
    key: String,
    session: String,
    archived: bool,
}

impl PendingOpen {
    pub fn new(origin: super::Origin, bot: &Bot) -> Self {
        Self {
            origin,
            key: bot.key(),
            session: bot.session_key(),
            archived: bot.is_archived,
        }
    }
}

impl BotSidebar {
    pub(super) fn finish_pending_open(&mut self, cx: &mut Context<Self>) {
        let Some(pending) = &self.pending_open else {
            return;
        };
        if !pending.origin.current() {
            self.pending_open = None;
            return;
        }
        if self
            .server(&pending.origin.machine.id)
            .is_none_or(|s| !s.available())
        {
            return;
        }
        let Some(pending) = self.pending_open.take() else {
            return;
        };
        if self
            .roster
            .by_session(&pending.session)
            .is_some_and(|bot| bot.matches(&pending.key) && bot.is_archived == pending.archived)
        {
            self.open(Some(pending.session), cx);
        } else if self
            .selected()
            .is_some_and(|bot| self.display.should_replace(bot))
        {
            self.open(None, cx);
        }
    }

    pub fn destinations(&self) -> impl Iterator<Item = BotDestination<'_>> {
        self.roster.active().filter_map(|bot| self.destination(bot))
    }

    pub fn is_current_destination(&self, key: &BotIdentity) -> bool {
        self.current_destination(key).is_some()
    }

    pub fn destination_avatar(&self, key: &BotIdentity, size: f32, cx: &App) -> Div {
        let Some((bot, art)) = self.current_destination(key) else {
            return div().size(px(size)).flex_shrink_0();
        };
        let portrait = bot
            .mascot
            .as_ref()
            .and_then(|look| art.cached_portrait(look, cx));
        avatar(bot.avatar_symbol(), portrait, size)
    }

    pub fn load_destination_avatar(&self, key: &BotIdentity, cx: &mut App) -> bool {
        let Some((bot, art)) = self.current_destination(key) else {
            return true;
        };
        bot.mascot
            .as_ref()
            .is_none_or(|look| art.load_local_portrait(look, cx))
    }

    fn current_destination(&self, key: &BotIdentity) -> Option<(&Bot, &Artwork)> {
        let server = self.server(&key.machine_id).filter(|s| s.available())?;
        let bot = self
            .roster
            .current_bot(key, server.client.connection_id())?;
        Some((bot, &server.art))
    }

    pub fn bot_sessions(&self) -> impl Iterator<Item = (ConnectionId, &str)> {
        self.destinations()
            .map(|bot| (bot.connection, bot.session_id))
    }

    pub fn is_archived_on(&self, machine_id: &str, session_id: &str) -> Option<bool> {
        let bot = self.roster.resolve_session(Some(machine_id), session_id)?;
        self.server(machine_id)?
            .status
            .archive_state(bot.is_archived)
    }

    pub fn project_bot(&self, machine_id: &str, project_id: &str) -> Option<BotDestination<'_>> {
        self.destination(self.roster.project_bot(machine_id, project_id)?)
    }

    pub fn selected_home(
        &self,
        workspace: &desktop_core::navigation::Workspace,
    ) -> Option<BotDestination<'_>> {
        self.destination(self.roster.selected_home(&self.display, workspace)?)
    }

    pub fn bot_destination(&self, machine_id: &str, bot_id: &str) -> Option<BotDestination<'_>> {
        if !valid_id(machine_id) || !valid_id(bot_id) {
            return None;
        }
        let bot = &self.roster.by_id(&qualified(machine_id, bot_id))?.bot;
        self.destination(bot)
    }

    pub fn session_destination(
        &self,
        machine_id: Option<&str>,
        session_id: &str,
    ) -> Option<BotDestination<'_>> {
        if machine_id.is_none()
            && (self.route_error.is_some() || self.servers.iter().any(|s| !s.available()))
        {
            return None;
        }
        let bot = self.roster.resolve_session(machine_id, session_id)?;
        self.destination(bot)
    }

    pub fn open_destination(
        &mut self,
        connection: ConnectionId,
        session_id: &str,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(server) = self
            .servers
            .iter()
            .find(|s| s.client.connection_id() == connection && s.available())
        else {
            return false;
        };
        let session = qualified(&server.machine.id, session_id);
        if self
            .roster
            .by_session(&session)
            .is_none_or(|bot| bot.is_archived)
        {
            return false;
        }
        self.open(Some(session), cx);
        true
    }

    fn destination<'a>(&'a self, bot: &'a Bot) -> Option<BotDestination<'a>> {
        let server = self.server(&bot.server_id).filter(|s| s.available())?;
        Some(BotDestination {
            machine_id: &bot.server_id,
            machine_name: &server.label,
            connection: server.client.connection_id(),
            is_archived: bot.is_archived,
            id: &bot.id,
            name: &bot.name,
            session_id: &bot.session_id,
        })
    }

    pub fn focus_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.search.is_some() || self.roster.active().next().is_none() {
            return;
        }
        let art = self
            .servers
            .iter()
            .map(|s| (s.machine.id.clone(), s.art.clone()))
            .collect();
        let menu =
            cx.new(|cx| SearchMenu::new(Kind::Bots, self.search_choices(), Some(&art), window, cx));
        cx.subscribe(&menu, |sidebar, menu, picked: &Picked, cx| {
            if sidebar.search.as_ref() != Some(&menu) {
                return;
            }
            sidebar.search = None;
            if let Some(id) = &picked.0
                && let Some(c) = sidebar.roster.by_id(id).filter(|c| !c.bot.is_archived)
            {
                sidebar.open(Some(c.bot.session_key()), cx);
            }
            cx.notify();
        })
        .detach();
        self.search = Some(menu);
        cx.notify();
    }

    fn search_choices(&self) -> Vec<Choice> {
        let mut choices = self.roster.choices();
        if self.servers.len() > 1 {
            for choice in &mut choices {
                let machine = crate::conversation::split_key(&choice.id).0;
                choice.machine = self.server(machine).map(|server| server.label.clone());
            }
        }
        choices
    }

    pub(super) fn update_search(&mut self, cx: &mut Context<Self>) {
        let Some(search) = &self.search else { return };
        let choices = self.search_choices();
        if choices.is_empty() {
            self.search = None;
        } else {
            search.update(cx, |menu, cx| menu.replace(choices, cx));
        }
    }

    pub(super) fn search_button(&self, cx: &Context<Self>) -> Popover {
        let trigger = Button::new("go-to-bot")
            .ghost()
            .small()
            .icon(IconName::Search)
            .when(
                self.display.window_selection && self.search.is_none(),
                |button| {
                    button
                        .opacity(0.)
                        .group_hover("workspace-toolbar", |style| style.opacity(1.))
                        .focus_visible(|style| style.opacity(1.))
                },
            )
            .accessibility_label("Go to Bot")
            .tooltip("Go to Bot");
        SearchMenu::popup("bot-search", trigger, self.search.as_ref(), cx).on_open_change(
            cx.listener(|sidebar, open, window, cx| {
                if *open {
                    sidebar.focus_search(window, cx);
                } else {
                    sidebar.search = None;
                    cx.notify();
                }
            }),
        )
    }

    pub(super) fn key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let modifiers = event.keystroke.modifiers;
        if !self.can_activate(window, cx)
            || modifiers.control
            || modifiers.platform
            || modifiers.alt
            || modifiers.shift
        {
            return;
        }
        match event.keystroke.key.as_str() {
            "up" => self.step(-1, cx),
            "down" => self.step(1, cx),
            "home" | "end" => {
                let mut visible = self.rows.iter().filter_map(|&row| self.roster.bot(row));
                let target = if event.keystroke.key == "home" {
                    visible.next()
                } else {
                    visible.next_back()
                };
                let session = target
                    .filter(|bot| !self.display.selected(bot))
                    .map(Bot::session_key);
                if let Some(session) = session {
                    self.open(Some(session), cx);
                }
            }
            _ => return,
        }
        window.prevent_default();
        cx.stop_propagation();
    }
}

impl Bot {
    fn avatar_symbol(&self) -> IconName {
        symbol(self.symbol_name.as_deref())
    }
}

impl Roster {
    fn current_bot(&self, key: &BotIdentity, connection: ConnectionId) -> Option<&Bot> {
        if key.connection != connection {
            return None;
        }

        let mut matches = self.conversations.iter().map(|c| &c.bot).filter(|bot| {
            bot.server_id == key.machine_id
                && (bot.id.eq_ignore_ascii_case(&key.id)
                    || bot.session_id.eq_ignore_ascii_case(&key.session_id))
        });
        let bot = matches.next()?;
        if matches.next().is_some()
            || bot.is_archived
            || bot.id != key.id
            || bot.session_id != key.session_id
        {
            return None;
        }
        bot.require_machine(&key.machine_id).ok()?;
        Some(bot)
    }

    pub(super) fn choices(&self) -> Vec<Choice> {
        self.active()
            .map(|bot| Choice {
                id: bot.key(),
                machine: None,
                name: bot.name.clone(),
                icon: bot.avatar_symbol(),
                mascot: bot.mascot.clone(),
                checked: false,
                enabled: true,
            })
            .collect()
    }
}

#[cfg(test)]
mod tests;
