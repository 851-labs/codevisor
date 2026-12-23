use super::{BotSidebar, roster::Placement};
use crate::{
    BotEvent,
    conversation::{Attention, Bot},
    sections::{Changes, Namespace, Sections},
};
use anyhow::Result;
use chrono::Utc;
use desktop_ui::run;
use gpui::Context;

enum Completion {
    Refresh,
    Sections(Sections),
    Archive {
        session: String,
        replacement: Option<String>,
    },
    Delete {
        session: String,
        warning: Option<String>,
    },
}

impl BotSidebar {
    pub(super) fn archive(&mut self, bot: Bot, archived: bool, cx: &mut Context<Self>) {
        let client = self.client.clone();
        let replacement = self.roster.replacement(&self.rows, &bot.id);
        self.write(
            async move {
                bot.archive(archived, &client).await?;
                if archived {
                    Ok(Completion::Archive {
                        session: bot.session_id,
                        replacement,
                    })
                } else {
                    Ok(Completion::Refresh)
                }
            },
            cx,
        );
    }

    pub(super) fn delete(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(conversation) = self.roster.by_id(id).filter(|c| c.bot.is_archived) else {
            return;
        };
        let bot = conversation.bot.clone();
        let mut cleanup = self.roster.sections.move_member(id, None);
        self.stamp(&mut cleanup);
        let client = self.client.clone();
        self.write(
            async move {
                client.delete::<()>(&bot.path()).await?;
                let warning = cleanup
                    .save(&client, Namespace::Bots)
                    .await
                    .err()
                    .map(|error| format!("Bot deleted. Couldn’t clear its section: {error}"));
                Ok(Completion::Delete {
                    session: bot.session_id,
                    warning,
                })
            },
            cx,
        );
    }

    pub(super) fn mark(&mut self, session: String, attention: Attention, cx: &mut Context<Self>) {
        let client = self.client.clone();
        self.write(
            async move {
                attention.toggle(&session, &client).await?;
                Ok(Completion::Refresh)
            },
            cx,
        );
    }

    pub(super) fn change_sections(&mut self, changes: Result<Changes>, cx: &mut Context<Self>) {
        self.place(
            changes.map(|changes| {
                Some(Placement {
                    changes,
                    order: None,
                })
            }),
            cx,
        );
    }

    pub(super) fn place(&mut self, placement: Result<Option<Placement>>, cx: &mut Context<Self>) {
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
        self.stamp(&mut placement.changes);
        let client = self.client.clone();
        self.write(
            async move {
                if let Some(order) = placement.order {
                    order.save(&client).await?;
                }
                Ok(placement
                    .changes
                    .save(&client, Namespace::Bots)
                    .await?
                    .map_or(Completion::Refresh, Completion::Sections))
            },
            cx,
        );
    }

    fn stamp(&mut self, changes: &mut Changes) {
        self.roster
            .sections
            .stamp(changes, Utc::now().timestamp_millis(), self.device);
    }

    fn write(
        &mut self,
        work: impl Future<Output = Result<Completion>> + Send + 'static,
        cx: &mut Context<Self>,
    ) {
        if self.writing {
            return;
        }
        self.writing = true;
        self.loading = None;
        self.write_error = None;
        run(cx, work, |sidebar, result, cx| {
            sidebar.writing = false;
            match result {
                Ok(completion) => {
                    sidebar.complete(completion, cx);
                    cx.emit(BotEvent::Changed);
                }
                Err(error) => sidebar.write_error = Some(error.to_string()),
            }
            sidebar.refresh(cx);
        })
        .detach();
        cx.notify();
    }

    fn complete(&mut self, completion: Completion, cx: &mut Context<Self>) {
        match completion {
            Completion::Archive {
                session,
                replacement,
            } => {
                if self.is_open(&session) {
                    self.open(replacement, cx);
                }
            }
            Completion::Delete { session, warning } => {
                self.write_error = warning;
                if self.is_open(&session) {
                    self.open(None, cx);
                }
            }
            Completion::Refresh => {}
            Completion::Sections(sections) => {
                self.roster.sections = sections;
                self.remember(true);
                self.rebuild(false, cx);
            }
        }
    }

    fn is_open(&self, session: &str) -> bool {
        self.display
            .selected
            .as_deref()
            .is_some_and(|id| id.eq_ignore_ascii_case(session))
    }
}
