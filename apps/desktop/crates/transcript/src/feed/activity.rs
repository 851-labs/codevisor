#[cfg(test)]
mod tests;

use super::{Api, Page, Request};
use crate::{
    TranscriptPane,
    model::{History, event::EventMarker},
};
use anyhow::{Result, ensure};
use chrono::{DateTime, Utc};

const MAX_PAGES: usize = 4;

impl TranscriptPane {
    pub(crate) fn earlier_request(&self) -> Option<Request> {
        let messages = self.visible_history();
        let activity = self.conversation.as_ref().map(|_| &self.history);
        earlier(messages, activity)
    }
}

fn earlier(messages: &History, activity: Option<&History>) -> Option<Request> {
    if let Some(context) = activity
        && let Some(cursor) = &context.before
        && (messages.before.is_none() || oldest(context) > oldest(messages))
    {
        return Some(Request::EarlierActivity(cursor.clone()));
    }
    messages.before.clone().map(Request::Older)
}

fn oldest(history: &History) -> Option<DateTime<Utc>> {
    let first = &history.turns.first()?.item;
    first
        .created_at
        .as_ref()
        .or(first.started_at.as_ref())?
        .parse()
        .ok()
}

pub(super) async fn load(api: &Api, cursor: &str) -> Result<Page> {
    let mut before = cursor.to_owned();
    let mut remaining = MAX_PAGES;
    loop {
        let mut page = api.conversation_context(Some(&before)).await?;
        keep_activity(&mut page);
        let Some(next) = &page.next_before else {
            return Ok(page);
        };
        ensure!(
            next.parse::<u64>()? < before.parse::<u64>()?,
            "Invalid activity cursor"
        );
        remaining -= 1;
        if remaining == 0 || !page.items.is_empty() {
            return Ok(page);
        }
        before.clone_from(next);
    }
}

fn keep_activity(page: &mut Page) {
    page.items.retain(|item| {
        item.origin.as_deref() == Some("event")
            && EventMarker::from_item(item).is_some_and(|event| event.visible_in_bot())
    });
}

pub(super) fn prepend(history: &mut History, page: Page) {
    if page.items.is_empty() {
        history.before = page.next_before;
    } else {
        history.prepend(page);
    }
}
