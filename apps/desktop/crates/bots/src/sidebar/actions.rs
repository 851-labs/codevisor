use super::{BotSidebar, Origin, Status, documents::Document, roster::Placement};
use crate::{
    BotEvent,
    conversation::{Attention, Bot},
    sections::Changes,
};
use anyhow::Result;
use chrono::Utc;
use desktop_core::{ConnectionId, navigation::AttentionMark};
use desktop_ui::run;
use gpui::{Context, EventEmitter, Task};

pub struct BotAttentionChange {
    pub connection: ConnectionId,
    pub session_id: String,
    pub mark: AttentionMark,
}

impl EventEmitter<BotAttentionChange> for BotSidebar {}

pub(super) struct Operation {
    pub origin: Origin,
    pub _task: Task<()>,
}

enum Completion {
    Refresh,
    Sections(Document),
    Archive(Box<Bot>),
    Delete {
        bot: Box<Bot>,
        warning: Option<String>,
    },
}

impl BotSidebar {
    pub(super) fn archive(&mut self, bot: Bot, archived: bool, cx: &mut Context<Self>) {
        let Some(origin) = self.bot_origin(&bot) else {
            return;
        };
        self.write(
            origin,
            None,
            move |route| async move {
                route.verify_bot(&bot).await?;
                let updated = bot.archive(archived, &route.client).await?;
                Ok(Completion::Archive(Box::new(updated)))
            },
            cx,
        );
    }

    pub(super) fn delete(&mut self, bot: Bot, cx: &mut Context<Self>) {
        if !bot.is_archived {
            return;
        }
        let Some(origin) = self.bot_origin(&bot) else {
            return;
        };
        let mut cleanup = self.roster.sections.move_member(&bot.id, None);
        if self.roster.ambiguous_member(&bot) {
            cleanup = Changes::default();
        }
        self.stamp(&mut cleanup);
        self.write(
            origin,
            None,
            move |route| async move {
                route.verify_bot(&bot).await?;
                route.client.delete::<()>(&bot.path()).await?;
                let mut warning = None;
                if !cleanup.is_empty() {
                    route.verify().await?;
                    if let Err(error) = Document::save(&route.client, cleanup).await {
                        warning = Some(format!("Bot deleted. Couldn’t clear its section: {error}"));
                    }
                }
                Ok(Completion::Delete {
                    bot: Box::new(bot),
                    warning,
                })
            },
            cx,
        );
    }

    pub(super) fn mark(&mut self, key: &str, attention: Attention, cx: &mut Context<Self>) {
        let Some(conversation) = self.roster.by_id(key) else {
            return;
        };
        if conversation.bot.is_archived || conversation.attention != Some(attention) {
            return;
        }
        let bot = conversation.bot.clone();
        let Some(origin) = self.bot_origin(&bot) else {
            return;
        };
        self.write(
            origin,
            Some((bot.session_id.clone(), attention)),
            move |route| async move {
                route.verify_bot(&bot).await?;
                attention.toggle(&bot.session_id, &route.client).await?;
                Ok(Completion::Refresh)
            },
            cx,
        );
    }

    fn bot_origin(&self, bot: &Bot) -> Option<Origin> {
        let current = &self.roster.by_id(&bot.key())?.bot;
        bot.require_current(current).ok()?;
        let server = self.server(&bot.server_id).filter(|s| s.available())?;
        Some(server.origin())
    }

    pub(super) fn change_sections(
        &mut self,
        moving: Option<&str>,
        changes: Result<Changes>,
        cx: &mut Context<Self>,
    ) {
        self.place(
            moving,
            changes.map(|changes| {
                Some(Placement {
                    changes,
                    order: None,
                })
            }),
            cx,
        );
    }

    pub(super) fn place(
        &mut self,
        moving: Option<&str>,
        placement: Result<Option<Placement>>,
        cx: &mut Context<Self>,
    ) {
        if !self.can_edit_sections() {
            return;
        }
        let mut placement = match placement {
            Ok(Some(placement)) => placement,
            Ok(None) => return,
            Err(error) => {
                self.write_error = Some(error.to_string());
                cx.notify();
                return;
            }
        };
        if placement.changes.is_empty() && placement.order.is_none() {
            return;
        }
        let bot = moving
            .and_then(|key| self.roster.by_id(key))
            .map(|c| c.bot.clone());
        let origin = if let Some(bot) = &bot {
            if bot.is_archived || self.roster.ambiguous_member(bot) {
                return;
            }
            self.bot_origin(bot)
        } else if moving.is_none() && placement.order.is_none() {
            self.server(&self.display.home).map(|s| s.origin())
        } else {
            None
        };
        let Some(origin) = origin else { return };
        self.stamp(&mut placement.changes);
        self.write(
            origin,
            None,
            move |route| async move {
                match bot {
                    Some(bot) => route.verify_bot(&bot).await?,
                    None => route.verify().await?,
                }
                if let Some(order) = placement.order {
                    order.save(&route.client).await?;
                    if placement.changes.is_empty() {
                        return Ok(Completion::Refresh);
                    }
                    route.verify().await?;
                }
                let document = Document::save(&route.client, placement.changes).await?;
                Ok(Completion::Sections(document))
            },
            cx,
        );
    }

    fn stamp(&mut self, changes: &mut Changes) {
        self.roster
            .sections
            .stamp(changes, Utc::now().timestamp_millis(), self.device);
    }

    fn write<F>(
        &mut self,
        origin: Origin,
        mark: Option<(String, Attention)>,
        work: impl FnOnce(Origin) -> F,
        cx: &mut Context<Self>,
    ) where
        F: Future<Output = Result<Completion>> + Send + 'static,
    {
        if self.writing.is_some() || !origin.current() {
            return;
        }
        self.write_error = None;
        if let Some((session, previous)) = &mark
            && let Some(mark) = previous.begin_mark()
        {
            cx.emit(BotAttentionChange {
                connection: origin.connection(),
                session_id: session.clone(),
                mark,
            });
        }
        for server in &mut self.servers {
            if server.client.connection_id() == origin.connection()
                && let Some(load) = server.loading.take()
            {
                load.refresh.enqueue(&mut server.queued);
            }
        }
        let route = origin.clone();
        let pending = work(origin.clone());
        let verify = origin.clone();
        let task = run(
            cx,
            async move {
                let result = pending.await?;
                verify.verify().await?;
                Ok(result)
            },
            move |sidebar, result, cx| {
                sidebar.writing = None;
                if let Some((session_id, previous)) = mark
                    && let Some(mark) = previous.finish_mark(result.is_ok() && route.current())
                {
                    cx.emit(BotAttentionChange {
                        connection: route.connection(),
                        session_id,
                        mark,
                    });
                }
                if !route.current() {
                    return;
                }
                match result {
                    Ok(completion) => {
                        let roster = matches!(
                            completion,
                            Completion::Archive(_) | Completion::Delete { .. }
                        );
                        sidebar.complete(&route, completion, cx);
                        if !sidebar.uses_navigation_feed || roster {
                            cx.emit(BotEvent::Changed(route.connection()));
                            sidebar.reload_machine_after_write(route.connection(), cx);
                        } else {
                            sidebar.finish_local_write(route.connection(), cx);
                        }
                    }
                    Err(error) => {
                        sidebar.write_error = Some(error.to_string());
                        sidebar.refresh_machine(route.connection(), cx);
                    }
                }
            },
        );
        self.writing = Some(Operation {
            origin,
            _task: task,
        });
        cx.notify();
    }

    fn complete(&mut self, origin: &Origin, completion: Completion, cx: &mut Context<Self>) {
        match completion {
            Completion::Archive(bot) => {
                let key = bot.key();
                let replace = self.display.should_replace(&bot);
                let replacement = self.roster.replacement(&self.rows, &key);
                if let Some(conversation) = self
                    .roster
                    .conversations
                    .iter_mut()
                    .find(|c| c.bot.matches(&key))
                {
                    conversation.update_bot(*bot);
                    self.roster.sort();
                    self.save_list(origin, cx);
                }
                if replace {
                    self.open(replacement, cx);
                }
                self.publish(false, cx);
            }
            Completion::Delete { bot, warning } => {
                self.write_error = warning;
                let key = bot.key();
                self.roster.conversations.retain(|c| !c.bot.matches(&key));
                self.save_list(origin, cx);
                self.publish(false, cx);
                if self.display.should_replace(&bot) {
                    self.open(None, cx);
                }
            }
            Completion::Refresh => {}
            Completion::Sections(sections) => {
                if let Some(server) = self
                    .servers
                    .iter_mut()
                    .find(|s| s.client.connection_id() == origin.connection())
                {
                    server.sections = sections;
                    if server.available() {
                        server.status = Status::Ready;
                    }
                    self.publish(false, cx);
                }
            }
        }
    }
}
