use super::{Detail, HistoryPage, same_message_id};
use crate::action::SessionApi;
use anyhow::{Result, ensure};
use desktop_transcript::AppAttribution;

#[derive(Debug, Default, Clone)]
pub(crate) struct Echoes(Vec<Echo>);

#[derive(Debug, Clone)]
struct Echo {
    id: String,
    attribution: Option<AppAttribution>,
}

pub(crate) struct Gap {
    from: u64,
    before: u64,
    cursor: u64,
}

impl Detail {
    pub fn next_sequence(&self) -> u64 {
        self.messages()
            .iter()
            .rev()
            .filter(|m| m.belongs_to(&self.session.id))
            .find_map(|m| m.sequence)
            .map_or(0, |n| n.saturating_add(1))
    }

    pub fn gap(&self, from: u64) -> Result<Option<Gap>> {
        let Some(cursor) = self.next_before.as_deref() else {
            return Ok(None);
        };
        let before = cursor.parse()?;
        Ok((before > from).then_some(Gap {
            from,
            before,
            cursor: self.event_cursor,
        }))
    }
}

impl Gap {
    pub async fn read(mut self, api: &SessionApi) -> Result<Echoes> {
        let mut echoes = Echoes::default();
        while self.before > self.from {
            let path = format!("{}/transcript?before={}&limit=64", api.path, self.before);
            let page = if api.client.is_runner() {
                api.client
                    .get::<super::runner::Page>(&path)
                    .await?
                    .earlier(&api.session, self.before, &mut self.cursor)?
            } else {
                api.client.get(&path).await?
            };
            self.collect(&api.session, page, &mut echoes)?;
        }
        Ok(echoes)
    }

    fn collect(&mut self, session: &str, page: HistoryPage, echoes: &mut Echoes) -> Result<()> {
        let next = page
            .next_before
            .as_deref()
            .map(str::parse::<u64>)
            .transpose()?
            .unwrap_or(0);
        ensure!(next < self.before, "Transcript cursor did not advance.");
        for item in page.items {
            ensure!(
                item.belongs_to(session),
                "Transcript does not belong to this chat."
            );
            if item.is_prompt()
                && item
                    .sequence
                    .is_some_and(|n| n >= self.from && n < self.before)
                && let Some(id) = item.message_id
            {
                echoes.0.push(Echo {
                    id,
                    attribution: item.attribution,
                });
            }
        }
        self.before = next;
        Ok(())
    }
}

impl Echoes {
    pub(super) fn contains(&self, id: &str, source: Option<&AppAttribution>, runner: bool) -> bool {
        self.0.iter().any(|echo| {
            same_message_id(&echo.id, id, runner) && echo.attribution.as_ref() == source
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn runner_queue_and_both_transcript_pages_use_exact_opaque_ids() {
        let mut detail: Detail = serde_json::from_value(json!({
            "session":{"id":"chat"}, "eventCursor":8, "nextBefore":"7",
            "items":[{"sessionId":"chat","role":"user","sequence":7,"messageId":"a"}],
            "promptQueue":[{"sessionId":"chat","id":"A","text":"separate"}]
        }))
        .unwrap();
        detail.runner = true;
        assert!(detail.echoed("a", None));
        assert!(!detail.echoed("A", None));
        assert_eq!(detail.queue().next().unwrap().id, "A");
        assert!(detail.received("A"));
        detail.prompt_queue.clear();
        assert!(!detail.received("A"));
        let mut gap = detail.gap(0).unwrap().unwrap();
        let page = serde_json::from_value(json!({
            "items":[{"sessionId":"chat","role":"user","sequence":5,"messageId":"b"}]
        }))
        .unwrap();
        gap.collect("chat", page, &mut detail.earlier_echoes)
            .unwrap();
        assert!(detail.received("b"));
        assert!(!detail.received("B"));
        detail.runner = false;
        assert!(detail.received("A"));
        assert!(detail.received("B"));
    }

    #[test]
    fn only_matching_user_echoes_since_the_previous_tail_bridge_a_reconnect_gap() {
        let mut tail: Detail = serde_json::from_value(json!({
            "session":{"id":"chat"}, "promptQueue":[], "eventCursor":42,
            "items":[{"sequence":21,"role":"assistant"},{"sequence":22,"role":"assistant"}],
            "nextBefore":"21"
        }))
        .unwrap();
        assert_eq!(tail.next_sequence(), 23);
        assert!(tail.gap(21).unwrap().is_none());
        let mut gap = tail.gap(10).unwrap().unwrap();
        let page = serde_json::from_value(json!({"items":[
            {"sessionId":"chat","sequence":16,"role":"user","messageId":"app","attribution":{"plugin":"Tools"}},
            {"sessionId":"chat","sequence":17,"role":"assistant","messageId":"assistant"},
            {"sessionId":"chat","sequence":18,"role":"user","messageId":"marker","origin":"fork"}
        ],"nextBefore":"16"})).unwrap();
        gap.collect("chat", page, &mut tail.earlier_echoes).unwrap();
        assert_eq!(gap.before, 16);
        let page = serde_json::from_value(json!({"items":[
            {"sessionId":"chat","sequence":7,"role":"user","messageId":"old"},
            {"sessionId":"CHAT","sequence":10,"role":"user","messageId":"SENT"}
        ],"nextBefore":"7"}))
        .unwrap();
        gap.collect("chat", page, &mut tail.earlier_echoes).unwrap();
        assert!(gap.before <= gap.from);
        assert!(tail.received("sent"));
        for other in ["assistant", "app", "old", "marker"] {
            assert!(!tail.received(other));
        }
    }

    #[test]
    fn a_repeated_cursor_or_foreign_session_cannot_confirm_a_send() {
        let corrupt: Detail = serde_json::from_value(json!({
            "eventCursor":10, "session":{"id":"chat"}, "promptQueue":[], "nextBefore":"not-a-number"
        }))
        .unwrap();
        assert!(corrupt.gap(0).is_err());
        for page in [
            json!({"items":[], "nextBefore":"12"}),
            json!({"items":[], "nextBefore":"not-a-number"}),
            json!({"items":[{"role":"user","sessionId":"other","sequence":8,"messageId":"id"}]}),
        ] {
            let mut gap = Gap {
                from: 5,
                before: 12,
                cursor: 10,
            };
            let mut echoes = Echoes::default();
            assert!(
                gap.collect("chat", serde_json::from_value(page).unwrap(), &mut echoes)
                    .is_err()
            );
            assert!(!echoes.contains("id", None, false));
        }
    }
}
