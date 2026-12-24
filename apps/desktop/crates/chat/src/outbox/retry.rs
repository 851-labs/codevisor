use super::{Attempt, Finished, Outbox, delivery::Outgoing};
use crate::{
    action::{Delivery, SessionApi},
    session::{Detail, RunnerRead},
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use desktop_transcript::ComposerFile;
use desktop_ui::run;
use gpui::{App, Context, PathPromptOptions};
use serde::Deserialize;
use std::path::PathBuf;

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

struct Check {
    detail: Detail,
    bot_echo: bool,
    files: Vec<PathBuf>,
}

impl Outbox {
    pub fn retry(&mut self, id: &str, cx: &mut Context<Self>) {
        if !self.bot.writable() {
            return;
        }
        let Some(entry) = self.entries.retry(id) else {
            return;
        };
        let delivery = entry.delivery();
        let runner = self.api.client.is_runner();
        if delivery.is_bot() != self.bot.conversation() || (runner && delivery.is_bot()) {
            entry.state = Attempt::Failed("The chat changed before delivery.".into());
            cx.notify();
            return;
        }
        let missing = entry.missing_files(cx);
        let picker = (!missing.is_empty()).then(|| {
            cx.prompt_for_paths(PathPromptOptions {
                files: true,
                directories: false,
                multiple: missing.len() > 1,
                prompt: Some("Reattach and Retry".into()),
            })
        });
        let api = self.api.clone();
        let read = self.reads.begin();
        let from = (!delivery.is_bot()).then(|| self.retry_from());
        let message = id.to_owned();
        let key = message.clone();
        let task = run(
            cx,
            async move {
                let files = match picker {
                    Some(dialog) => {
                        let paths = dialog.await??.with_context(|| {
                            format!("Choose {} again to retry.", missing.join(", "))
                        })?;
                        selected_files(&missing, paths)?
                    }
                    None => Vec::new(),
                };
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
            move |this, result, cx| this.finish_retry(&key, result, cx),
        );
        self.requests.insert(id.to_owned(), task);
        if delivery.is_bot() {
            self.schedule_progress(cx);
        }
        cx.notify();
    }

    fn finish_retry(&mut self, id: &str, result: Result<Check>, cx: &mut Context<Self>) {
        if !self.active() {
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
            if self.bot.writable() && entry.delivery().is_bot() == self.bot.conversation() {
                entry.resume_uploads(check.files, &self.api.client, cx);
            } else {
                entry.state = Attempt::Failed("The chat changed before delivery.".into());
            }
        }
        cx.emit(Finished { error: None });
        self.drain(cx);
    }
}

impl Outgoing {
    fn missing_files(&self, cx: &App) -> Vec<String> {
        self.files
            .iter()
            .map(|file| file.read(cx))
            .filter(|chip| chip.needs_file())
            .map(|chip| chip.display_name().to_owned())
            .collect()
    }

    fn resume_uploads(&self, files: Vec<PathBuf>, client: &Client, cx: &mut App) {
        let mut paths = files.into_iter();
        for file in &self.files {
            if file.read(cx).error().is_some() {
                file.update(cx, |chip, cx| {
                    if chip.needs_file()
                        && let Some(path) = paths.next()
                    {
                        chip.replace_file(path);
                    }
                    chip.start(client.clone(), cx);
                });
            }
        }
    }
}

fn selected_files(missing: &[String], mut paths: Vec<PathBuf>) -> Result<Vec<PathBuf>> {
    ensure!(
        paths.len() == missing.len() && paths.iter().all(|path| ComposerFile::accepts_path(path)),
        "Choose {} on this device to finish uploading.",
        missing.join(", ")
    );
    for (index, name) in missing.iter().enumerate() {
        if let Some(offset) = paths[index..].iter().position(|path| {
            path.file_name().and_then(|value| value.to_str()) == Some(name.as_str())
        }) {
            paths.swap(index, index + offset);
        }
    }
    Ok(paths)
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

    #[test]
    fn replacement_uploads_require_a_complete_selection_and_preserve_file_order() {
        let root = if cfg!(windows) {
            r"C:\picked"
        } else {
            "/picked"
        };
        let first = PathBuf::from(root).join("first.png");
        let last = PathBuf::from(root).join("last.png");
        let names = ["first.png".to_owned(), "last.png".to_owned()];
        assert!(selected_files(&names, vec![first.clone()]).is_err());
        assert!(selected_files(&names, vec![first.clone(), "relative.png".into()]).is_err());
        assert_eq!(
            selected_files(&names, vec![last.clone(), first.clone()]).unwrap(),
            [first, last]
        );
    }
}
