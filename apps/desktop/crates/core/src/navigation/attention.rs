use super::Session;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Attention {
    pub unread: bool,
    pub sequence: u64,
}

impl Session {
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
