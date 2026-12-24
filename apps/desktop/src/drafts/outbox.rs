use super::Drafts;
use desktop_chat::OutboxSnapshot;

impl Drafts {
    pub fn has_outbox(&self, machine: &str, instance: Option<&str>, session: &str) -> bool {
        let pending = self.pending.borrow();
        pending.generation == self.generation
            && instance
                .and_then(|id| pending.data.get(machine)?.outboxes.get(id)?.get(session))
                .is_some_and(|snapshot| !snapshot.is_empty())
    }

    pub fn outbox(&self, machine: &str, instance: &str, session: &str) -> Option<OutboxSnapshot> {
        let pending = self.pending.borrow();
        if pending.generation != self.generation {
            return None;
        }
        pending
            .data
            .get(machine)?
            .outboxes
            .get(instance)?
            .get(session)
            .cloned()
    }

    pub fn save_outbox(
        &self,
        machine: &str,
        instance: &str,
        session: &str,
        snapshot: &OutboxSnapshot,
    ) {
        let mut released = Vec::new();
        self.pending.send_if_modified(|pending| {
            if pending.generation != self.generation
                || [machine, instance, session]
                    .iter()
                    .any(|v| v.trim().is_empty())
            {
                return false;
            }
            let instances = &mut pending.data.entry(machine.into()).or_default().outboxes;
            if let Some(old) = instances
                .get(instance)
                .and_then(|sessions| sessions.get(session))
            {
                if old == snapshot {
                    return false;
                }
                released =
                    super::attachments::released_files(old.staged_files(), snapshot.staged_files());
            }
            if snapshot.is_empty() {
                let Some(sessions) = instances.get_mut(instance) else {
                    return false;
                };
                if sessions.remove(session).is_none() {
                    return false;
                }
                if sessions.is_empty() {
                    instances.remove(instance);
                }
            } else {
                let sessions = instances.entry(instance.into()).or_default();
                sessions.insert(session.into(), snapshot.clone());
            }
            pending.revision += 1;
            pending.flush = true;
            true
        });
        crate::launch::discard_staged(self, released);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn message() -> OutboxSnapshot {
        serde_json::from_value(json!({
            "machine":"server","session":"chat","messages":[{
                "messageId":"original","clientActionId":"1082917e-ea9f-46af-8624-3a0995c1643b",
                "text":"not delivered","delivery":"steer","uploads":[]
            }]
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn outgoing_messages_survive_restart_only_on_the_original_server_instance_and_chat()
    -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let (drafts, writer) = Drafts::load(temp.path())?;
        let saved = message();
        drafts.save_outbox("server", "instance", "chat", &saved);
        drafts.checkpoint().await?;
        drop(drafts);
        writer.await?;
        let (mut drafts, writer) = Drafts::load(temp.path())?;
        assert_eq!(
            drafts.outbox("server", "instance", "chat").as_ref(),
            Some(&saved)
        );
        assert!(drafts.has_outbox("server", Some("instance"), "chat"));
        assert!(!drafts.has_outbox("server", None, "chat"));
        assert!(!drafts.has_outbox("server", Some("replacement"), "chat"));
        assert!(drafts.outbox("server", "replacement", "chat").is_none());
        assert!(drafts.outbox("other", "instance", "chat").is_none());
        assert!(drafts.outbox("server", "instance", "other").is_none());
        drafts.save_outbox("server", "instance", "chat", &OutboxSnapshot::default());
        drafts.checkpoint().await?;
        assert!(drafts.outbox("server", "instance", "chat").is_none());
        assert!(!drafts.has_outbox("server", Some("instance"), "chat"));
        let stale = drafts.clone();
        drafts.clear()?;
        stale.save_outbox("server", "instance", "chat", &saved);
        drafts.cleared().await?;
        drop(stale);
        drop(drafts);
        writer.await?;
        let (drafts, writer) = Drafts::load(temp.path())?;
        assert!(drafts.outbox("server", "instance", "chat").is_none());
        drop(drafts);
        writer.await?;
        Ok(())
    }
}
