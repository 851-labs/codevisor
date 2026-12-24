use super::{Attempt, Finished, Outbox, delivery::Outgoing};
use crate::{
    action::{Delivery, SessionApi},
    attachments::FileRetry,
    session::{Detail, RunnerRead},
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use desktop_ui::run;
use gpui::Context;
use serde::Deserialize;
use std::time::Instant;
use uuid::Uuid;

pub async fn first_prompt_received(
    client: &Client,
    server: &str,
    session: &str,
    message: &str,
) -> Result<bool> {
    ensure!(
        !client.is_runner() && !server.is_empty() && !session.is_empty() && !message.is_empty(),
        "Reconnect to the original chat before retrying."
    );
    let detail = SessionApi::new(client.clone(), session)
        .delivery_snapshot(message, Some(0), None)
        .await?;
    verified_delivery(&detail, server, session, message)
}

fn verified_delivery(detail: &Detail, server: &str, session: &str, message: &str) -> Result<bool> {
    ensure!(
        detail.session.server_id == server && detail.belongs_to(session),
        "The chat belongs to another session or machine."
    );
    Ok(detail.received(message))
}

struct Retry {
    id: String,
    action: Uuid,
    started: Instant,
    delivery: Delivery,
}

impl Retry {
    fn capture(entry: &Outgoing) -> Option<Self> {
        let Attempt::Checking(started) = entry.state else {
            return None;
        };
        Some(Self {
            id: entry.prompt.message_id.clone(),
            action: entry.prompt.client_action_id,
            started,
            delivery: entry.delivery(),
        })
    }

    fn matches(&self, entry: &Outgoing) -> bool {
        entry.prompt.message_id == self.id
            && entry.prompt.client_action_id == self.action
            && entry.delivery() == self.delivery
            && matches!(entry.state, Attempt::Checking(started) if started == self.started)
    }

    fn pending(&self, outbox: &mut Outbox) -> bool {
        if !outbox.active() {
            return false;
        }
        let Some(entry) = outbox.entries.request(&self.id) else {
            outbox.requests.remove(&self.id);
            return false;
        };
        self.matches(entry)
    }

    fn current<'a>(&self, outbox: &'a mut Outbox) -> Option<&'a mut Outgoing> {
        if !outbox.active()
            || !outbox.bot.writable()
            || self.delivery.is_bot() != outbox.bot.conversation()
        {
            return None;
        }
        outbox
            .entries
            .request(&self.id)
            .filter(|entry| self.matches(entry))
    }
}

struct Check {
    detail: Detail,
    bot_echo: bool,
    files: FileRetry,
}

impl Outbox {
    pub fn retry(&mut self, id: &str, cx: &mut Context<Self>) {
        if !self.active() || !self.bot.writable() {
            return;
        }
        let Some(entry) = self.entries.retry(id) else {
            return;
        };
        let delivery = entry.delivery();
        if delivery.is_bot() != self.bot.conversation()
            || (self.api.client.is_runner() && delivery.is_bot())
        {
            entry.state = Attempt::Failed("The chat changed before delivery.".into());
            cx.notify();
            return;
        }
        let Some(retry) = Retry::capture(entry) else {
            return;
        };
        let checks = FileRetry::check(&entry.files, cx);
        let task = cx.spawn(async move |weak, cx| {
            let selection = async {
                let failed = checks.await?;
                let files = weak.update(cx, |this, cx| {
                    let entry = retry
                        .current(this)
                        .context("The chat changed before delivery.")?;
                    failed.prepare(&entry.files, cx)
                })??;
                files
                    .select(&weak, cx, |this, cx, files| {
                        retry
                            .current(this)
                            .is_some_and(|entry| files.current(&entry.files, cx))
                    })
                    .await
            }
            .await;
            let _ = weak.update(cx, |this, cx| {
                this.check_retry(retry, selection, cx);
            });
        });
        self.requests.insert(id.to_owned(), task);
        if delivery.is_bot() {
            self.schedule_progress(cx);
        }
        cx.notify();
    }

    fn check_retry(
        &mut self,
        retry: Retry,
        selection: Result<Option<FileRetry>>,
        cx: &mut Context<Self>,
    ) {
        if !retry.pending(self) {
            return;
        }
        let cancelled = matches!(selection, Ok(None));
        let result = selection.and_then(|choice| {
            let files = choice.context("Choose the missing attachments again to retry.")?;
            let entry = retry
                .current(self)
                .context("The chat changed before delivery.")?;
            ensure!(
                files.current(&entry.files, cx),
                "The attachments changed. Try again."
            );
            Ok(files)
        });
        let files = match result {
            Ok(files) => files,
            Err(error) => {
                let message = error.to_string();
                self.requests.remove(&retry.id);
                self.entries
                    .checked(&retry.id, self.reads.cursor(), Err(message.clone()));
                cx.emit(Finished {
                    error: (!cancelled).then_some(message),
                });
                self.drain(cx);
                return;
            }
        };
        let api = self.api.clone();
        let read = self.reads.begin();
        let delivery = retry.delivery;
        let from = (!delivery.is_bot()).then(|| self.retry_from());
        let message = retry.id.clone();
        let key = retry.id.clone();
        let task = run(
            cx,
            async move {
                let detail = api.delivery_snapshot(&message, from, read).await?;
                let bot_echo = match delivery {
                    Delivery::Bot { after_sequence } if !detail.received(&message) => {
                        api.bot_delivered(&message, after_sequence).await?
                    }
                    _ => false,
                };
                Ok(Check {
                    detail,
                    bot_echo,
                    files,
                })
            },
            move |this, result, cx| this.finish_retry(&retry, result, cx),
        );
        self.requests.insert(key, task);
    }

    fn finish_retry(&mut self, retry: &Retry, result: Result<Check>, cx: &mut Context<Self>) {
        let id = retry.id.as_str();
        if !retry.pending(self) {
            return;
        }
        self.requests.remove(id);
        let result = result.and_then(|check| {
            if check.detail.runner {
                ensure!(
                    self.install(&check.detail),
                    "The chat changed while checking delivery. Try again."
                );
            }
            Ok(check)
        });
        if let Ok(check) = &result {
            if check.bot_echo {
                self.entries.confirm_bot(|message| message == id);
            }
            if self
                .reads
                .cursor()
                .is_none_or(|cursor| cursor <= check.detail.event_cursor)
            {
                self.paused = check.detail.update_gate.is_some();
            }
        }
        self.entries.checked(
            id,
            self.reads.cursor(),
            result
                .as_ref()
                .map(|check| &check.detail)
                .map_err(ToString::to_string),
        );
        if let Ok(check) = result
            && let Some(entry) = self.entries.request(id)
            && matches!(entry.state, Attempt::Waiting)
        {
            if !self.bot.writable() || entry.delivery().is_bot() != self.bot.conversation() {
                entry.state = Attempt::Failed("The chat changed before delivery.".into());
            } else if let Err(error) = check.files.resume(&entry.files, &self.api.client, cx) {
                entry.state = Attempt::Failed(error.to_string());
            }
        }
        cx.emit(Finished { error: None });
        self.drain(cx);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BotPage {
    messages: Vec<BotMessage>,
    has_more: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BotMessage {
    id: String,
    session_id: String,
    sequence: u64,
    sender: String,
}

#[derive(Debug, PartialEq, Eq)]
enum BotLookup {
    Delivered,
    Missing,
    Earlier(u64),
}

impl SessionApi {
    async fn delivery_snapshot(
        &self,
        message: &str,
        from: Option<u64>,
        read: Option<RunnerRead>,
    ) -> Result<Detail> {
        let queue = if self.client.is_runner() {
            Vec::new()
        } else {
            self.visible_queue().await?
        };
        let mut detail = self.detail(read).await?;
        ensure!(
            detail.belongs_to(&self.session),
            "Session does not belong to this chat."
        );
        detail.prompt_queue.extend(queue);
        let from = if read.is_some_and(|read| read.rolled_back(detail.event_cursor)) {
            Some(0)
        } else {
            from
        };
        if let Some(from) = from
            && !detail.received(message)
            && let Some(gap) = detail.gap(from)?
        {
            detail.earlier_echoes = gap.read(self).await?;
        }
        Ok(detail)
    }

    async fn bot_delivered(&self, id: &str, after: Option<u64>) -> Result<bool> {
        let mut before = None;
        loop {
            let mut path = format!("{}/conversation?limit=200", self.path);
            if let Some(cursor) = before {
                path.push_str(&format!("&before={cursor}"));
            }
            let page: BotPage = self.client.get(&path).await?;
            match page.lookup(&self.session, id, before, after)? {
                BotLookup::Delivered => return Ok(true),
                BotLookup::Missing => return Ok(false),
                BotLookup::Earlier(cursor) => before = Some(cursor),
            }
        }
    }
}

impl BotPage {
    fn lookup(
        &self,
        session: &str,
        id: &str,
        before: Option<u64>,
        after: Option<u64>,
    ) -> Result<BotLookup> {
        ensure!(
            self.messages
                .iter()
                .all(|item| item.session_id.eq_ignore_ascii_case(session)
                    && !item.id.trim().is_empty()
                    && item.sequence > 0
                    && before.is_none_or(|cursor| item.sequence < cursor)),
            "Couldn’t verify this chat’s messages."
        );
        if self
            .messages
            .iter()
            .any(|item| item.sender == "user" && item.id.eq_ignore_ascii_case(id))
        {
            return Ok(BotLookup::Delivered);
        }
        if !self.has_more
            || self
                .messages
                .iter()
                .any(|item| Some(item.sequence) == after)
        {
            return Ok(BotLookup::Missing);
        }
        let first = self
            .messages
            .iter()
            .map(|item| item.sequence)
            .min()
            .context("Missing earlier bot messages.")?;
        Ok(BotLookup::Earlier(first))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_picker_is_bound_to_one_writable_retry_attempt() {
        use crate::{BotState, action::Prompt};
        let client = Client::new("https://example.invalid", None).unwrap();
        let mut outbox = Outbox::new(SessionApi::new(client, "chat"));
        outbox.bot = BotState::Ordinary;
        let prompt = Prompt::new("pending".into(), Vec::new(), Delivery::Queue);
        let id = prompt.message_id.clone();
        outbox
            .entries
            .insert(prompt, vec![], Some("interrupted".into()));
        let retry = Retry::capture(outbox.entries.retry(&id).unwrap()).unwrap();
        assert!(retry.current(&mut outbox).is_some());
        outbox.bot = BotState::Loading;
        assert!(retry.current(&mut outbox).is_none());
        outbox.bot = BotState::Ordinary;
        outbox.entries.checked(&id, None, Err("cancelled".into()));
        assert!(!retry.pending(&mut outbox));
        let next = outbox.entries.retry(&id).unwrap();
        next.state = Attempt::Checking(retry.started + std::time::Duration::from_secs(1));
        assert!(retry.current(&mut outbox).is_none());
        let next = Retry::capture(outbox.entries.request(&id).unwrap()).unwrap();
        assert!(next.current(&mut outbox).is_some());
        outbox.invalidate();
        assert!(next.current(&mut outbox).is_none());
    }

    #[test]
    fn first_send_recovery_needs_the_same_machine_chat_and_user_message() {
        let decode = |item: serde_json::Value| {
            serde_json::from_value::<Detail>(json!({
                "session":{"id":"chat","serverId":"original"},"eventCursor":3,
                "promptQueue":[{"text":"message","sessionId":"chat","id":"queued"}],
                "items":[item]
            }))
            .unwrap()
        };
        let receipt = json!({"id":"row","sessionId":"chat","role":"user","text":"sent","messageId":"first","isGenerating":false});
        let detail = decode(receipt.clone());
        let check = |id| verified_delivery(&detail, "original", "chat", id).unwrap();
        assert!(check("first"));
        assert!(check("queued"));
        assert!(!check("row"));
        assert!(!check("another"));
        assert!(verified_delivery(&detail, "another", "chat", "first").is_err());
        assert!(verified_delivery(&detail, "original", "another", "first").is_err());
        for (field, value) in [
            ("sessionId", "other"),
            ("role", "assistant"),
            ("origin", "system"),
            ("origin", "fork"),
        ] {
            let mut other = receipt.clone();
            other[field] = json!(value);
            assert!(!verified_delivery(&decode(other), "original", "chat", "first").unwrap());
        }
    }

    #[test]
    fn a_bot_retry_checks_user_messages_back_to_the_anchor_and_rejects_bad_pages() {
        let page: BotPage = serde_json::from_value(json!({
            "hasMore": true,
            "messages":[
                {"sessionId":"CHAT","sender":"bot","sequence":41,"id":"bot"},
                {"sessionId":"chat","sender":"user","sequence":40,"id":"SENT"}
            ]
        }))
        .unwrap();
        assert_eq!(
            page.lookup("chat", "sent", None, None).unwrap(),
            BotLookup::Delivered
        );
        assert_eq!(
            page.lookup("chat", "bot", None, Some(20)).unwrap(),
            BotLookup::Earlier(40)
        );
        assert_eq!(
            page.lookup("chat", "other", None, Some(40)).unwrap(),
            BotLookup::Missing
        );
        assert!(page.lookup("chat", "sent", Some(41), None).is_err());
        assert!(page.lookup("other", "sent", None, None).is_err());
        let empty = BotPage {
            messages: vec![],
            has_more: true,
        };
        assert!(empty.lookup("chat", "other", None, None).is_err());
    }
}
