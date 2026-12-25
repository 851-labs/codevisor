mod connect;
use super::{BotSidebar, Origin, Status, roster::Row};
use crate::{
    avatar::{avatar, symbol},
    conversation::{Bot, valid_id},
};
pub use connect::{BotMachine, ConnectBot, SandboxLink};
use desktop_core::ConnectionId;
use desktop_ui::{Activate, column, row};
use gpui::{AnyElement, Context, EventEmitter, FontWeight, Role, div, prelude::*, px};
use gpui_component::ActiveTheme;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::Arc};

#[cfg(test)]
mod tests;

pub(super) fn revoked(error: &anyhow::Error) -> bool {
    desktop_core::sync::is_identity_mismatch(error)
        || error
            .downcast_ref::<desktop_core::ServerError>()
            .is_some_and(|error| matches!(error.status.as_u16(), 401 | 403 | 404 | 410))
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedBots {
    pub server: String,
    pub installation: String,
    name: String,
    #[serde(skip)]
    connect: Option<BotMachine>,
    entries: Arc<[Entry]>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Entry {
    id: String,
    project: String,
    workspace: String,
    session: String,
    name: String,
    symbol: Option<String>,
    archived: bool,
}

impl From<&Bot> for Entry {
    fn from(bot: &Bot) -> Self {
        Self {
            id: bot.id.clone(),
            project: bot.project_id.clone(),
            workspace: bot.workspace_id.clone(),
            session: bot.session_id.clone(),
            name: bot.name.clone(),
            symbol: bot.symbol_name.clone(),
            archived: bot.is_archived,
        }
    }
}

impl SavedBots {
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn valid(&self) -> bool {
        let mut bots = HashSet::new();
        let mut workspaces = HashSet::new();
        let mut sessions = HashSet::new();
        valid_id(&self.server)
            && valid_id(&self.installation)
            && self.entries.iter().all(|entry| {
                valid_id(&entry.id)
                    && valid_id(&entry.workspace)
                    && valid_id(&entry.session)
                    && (entry.project.is_empty() || valid_id(&entry.project))
                    && bots.insert(entry.id.to_ascii_lowercase())
                    && workspaces.insert(entry.workspace.to_ascii_lowercase())
                    && sessions.insert(entry.session.to_ascii_lowercase())
            })
    }

    pub(super) fn waiting(
        &self,
        machine: &desktop_core::navigation::Machine,
        status: &Status,
    ) -> bool {
        self.server == machine.id
            && machine.machine_id.as_ref() == Some(&self.installation)
            && matches!(status, Status::Pending | Status::Failed(_))
    }
}

pub struct BotListUpdate {
    pub connection: ConnectionId,
    pub list: SavedBots,
}

impl EventEmitter<BotListUpdate> for BotSidebar {}

impl BotSidebar {
    pub(super) fn save_list(&self, origin: &Origin, cx: &mut Context<Self>) {
        let machine = &origin.machine;
        if !self.uses_navigation_feed || !origin.current() {
            return;
        }
        let Some(installation) = &machine.machine_id else {
            return;
        };
        let list = SavedBots {
            server: machine.id.clone(),
            installation: installation.clone(),
            name: machine.name.clone(),
            connect: None,
            entries: self
                .roster
                .conversations
                .iter()
                .filter(|item| item.bot.server_id == machine.id)
                .map(|item| Entry::from(&item.bot))
                .collect(),
        };
        if list.valid() {
            cx.emit(BotListUpdate {
                connection: origin.connection(),
                list,
            });
        }
    }

    pub fn set_saved_bots(&mut self, lists: Vec<SavedBots>, cx: &mut Context<Self>) {
        if lists != self.saved {
            self.saved = lists;
            self.rebuild(false, cx);
        }
    }

    pub(super) fn include_saved(&self, rows: &mut Vec<Row>) {
        let mut active = Vec::new();
        let mut archived = Vec::new();
        for (server, list) in self.saved.iter().enumerate() {
            if self
                .server(&list.server)
                .is_some_and(|s| !list.waiting(&s.machine, &s.status))
            {
                continue;
            }
            for (index, bot) in list.entries.iter().enumerate() {
                let target = if bot.archived {
                    &mut archived
                } else {
                    &mut active
                };
                target.push(Row::Saved(server, index));
            }
        }
        let start = rows.iter().position(|&row| row == Row::Archived);
        let position = start.unwrap_or(rows.len());
        rows.splice(position..position, active);
        if !archived.is_empty() {
            if start.is_none() {
                rows.push(Row::Archived);
            }
            if self.display.preferences.archived_expanded {
                rows.extend(archived);
            }
        }
    }

    pub(super) fn saved_row(&self, server: usize, index: usize, cx: &Context<Self>) -> AnyElement {
        let list = &self.saved[server];
        let bot = &list.entries[index];
        let busy = self.connecting.upgrade();
        let request = list.request(bot).filter(|action| self.offers(action));
        let status = match self.server(&list.server).map(|s| &s.status) {
            None if busy
                .as_ref()
                .is_some_and(|action| action.points_to(list, bot)) =>
            {
                if busy.as_ref().is_some_and(|a| a.waking()) {
                    "Waking sandbox…"
                } else {
                    "Connecting…"
                }
            }
            None if request.as_ref().is_some_and(|a| a.waking()) => "Wake & Connect",
            None if request.is_some() => "Connect",
            Some(Status::Pending) => "Connecting…",
            Some(_) => "Unavailable",
            None => "Disconnected",
        };
        let label = if list.name.trim().is_empty() || list.name.contains(char::is_control) {
            &list.server
        } else {
            &list.name
        };
        let detail = format!("{status} · {label}");
        let line = row()
            .w_full()
            .py(px(15.))
            .pl(px(16.))
            .pr(px(10.))
            .gap(px(6.))
            .opacity(if bot.archived { 0.55 } else { 0.82 })
            .child(avatar(symbol(bot.symbol.as_deref()), None, 40.))
            .child(
                column()
                    .flex_1()
                    .min_w_0()
                    .gap(px(2.))
                    .line_height(px(16.))
                    .child(
                        div()
                            .w_full()
                            .truncate()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(bot.name.clone()),
                    )
                    .child(
                        div()
                            .w_full()
                            .line_clamp(2)
                            .h(px(32.))
                            .overflow_hidden()
                            .text_color(cx.theme().muted_foreground)
                            .when(request.is_some(), |d| d.text_color(cx.theme().primary))
                            .child(detail),
                    ),
            );
        let Some(request) = request else {
            return line.into_any_element();
        };
        let hover = cx.theme().foreground.opacity(0.08);
        let action = if request.waking() {
            "Wake and connect to"
        } else {
            "Connect to"
        };
        line.id(format!("connect-bot-{}-{}", list.server, bot.id))
            .role(Role::Button)
            .aria_label(format!("{action} {label} and open {}", bot.name))
            .tab_index(0)
            .cursor_pointer()
            .rounded(px(8.5))
            .hover(move |d| d.bg(hover))
            .on_activate(Self::listener(cx, move |sidebar, _, cx| {
                if sidebar.offers(&request) {
                    cx.emit(request.clone());
                }
            }))
            .into_any_element()
    }
}
