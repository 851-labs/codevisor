use super::Session;
use serde::Deserialize;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ActionRequiredKind {
    Question,
    Approval,
    PlanApproval,
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum TurnFailure {
    Error,
    UsageLimit,
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Attention {
    pub unread: bool,
    pub sequence: u64,
}

impl Session {
    pub fn unseen_attention(&self) -> Option<Attention> {
        let mut attention = self.attention()?;
        if let Some(seen) = self.last_seen_attention_sequence {
            attention.unread =
                self.unread_count > 0 || self.has_unread_error || attention.sequence > seen;
        }
        attention.unread.then_some(attention)
    }

    pub fn attention(&self) -> Option<Attention> {
        Some(Attention {
            unread: self.unread_count > 0
                || self.has_unread_error
                || self.sidebar_state == "unread",
            sequence: self.latest_attention_sequence?,
        })
    }
}

impl Attention {
    pub async fn toggle(self, session_id: &str, client: &crate::Client) -> anyhow::Result<()> {
        let path = format!("/v1/sessions/{}", crate::segment(session_id));
        anyhow::ensure!(
            self.unread || !client.is_runner(),
            "This sandbox doesn’t support marking chats unread."
        );
        let (action, body) = if self.unread {
            ("read", serde_json::json!({"throughSequence":self.sequence}))
        } else {
            ("unread", serde_json::json!({}))
        };
        client
            .post::<serde_json::Value>(&format!("{path}/{action}"), &body)
            .await?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AttentionMark {
    Hold(u64),
    Release(u64),
}

impl Attention {
    pub fn begin_mark(self) -> Option<AttentionMark> {
        (!self.unread).then_some(AttentionMark::Hold(self.sequence))
    }

    pub fn finish_mark(self, succeeded: bool) -> Option<AttentionMark> {
        (self.unread == succeeded).then_some(AttentionMark::Release(self.sequence))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat() -> Session {
        serde_json::from_value(serde_json::json!({"id":"test","title":"Chat","harnessId":"test","projectId":"project","createdAt":"","latestAttentionSequence":8,"lastSeenAttentionSequence":8})).unwrap()
    }

    #[test]
    fn read_through_the_latest_unseen_sequence_even_when_the_sidebar_is_busy() {
        let mut chat = chat();
        chat.sidebar_state = "inProgress".into();
        assert_eq!(chat.unseen_attention(), None);
        chat.last_seen_attention_sequence = Some(6);
        assert_eq!(
            chat.unseen_attention(),
            Some(Attention {
                unread: true,
                sequence: 8
            })
        );
        chat.last_seen_attention_sequence = Some(8);
        chat.unread_count = 1;
        assert!(chat.unseen_attention().is_some());
        chat.unread_count = 0;
        chat.has_unread_error = true;
        assert!(chat.unseen_attention().is_some());
    }

    #[test]
    fn inferred_unread_only_fills_in_for_missing_read_state() {
        let mut chat = chat();
        chat.sidebar_state = "unread".into();
        assert!(chat.unseen_attention().is_none());
        chat.last_seen_attention_sequence = None;
        assert!(chat.unseen_attention().is_some());
        chat.latest_attention_sequence = None;
        assert!(chat.unseen_attention().is_none());
    }

    #[test]
    fn marking_unread_holds_through_success_and_releases_on_rejection() {
        let read = Attention {
            unread: false,
            sequence: 4,
        };
        assert_eq!(read.begin_mark(), Some(AttentionMark::Hold(4)));
        assert_eq!(read.finish_mark(true), None);
        assert_eq!(read.finish_mark(false), Some(AttentionMark::Release(4)));
    }

    #[test]
    fn a_read_write_cannot_retry_automatically_after_rejection() {
        let unread = Attention {
            unread: true,
            sequence: 5,
        };
        assert_eq!(unread.begin_mark(), None);
        assert_eq!(unread.finish_mark(false), None);
        assert_eq!(unread.finish_mark(true), Some(AttentionMark::Release(5)));
    }
}
