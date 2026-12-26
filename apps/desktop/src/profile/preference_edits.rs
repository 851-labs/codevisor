use desktop_core::preferences::{Changes, Preferences};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct PreferenceEdits {
    device: Uuid,
    #[serde(default, skip_serializing_if = "Changes::is_empty")]
    sending: Changes,
    #[serde(default, skip_serializing_if = "Changes::is_empty")]
    queued: Changes,
}

impl PreferenceEdits {
    pub(crate) fn bind(&mut self, device: Uuid) {
        if self.device != device {
            *self = Self {
                device,
                ..Default::default()
            };
        }
    }

    pub(crate) fn record(
        &mut self,
        key: &str,
        before: Option<Value>,
        after: Option<Value>,
    ) -> anyhow::Result<()> {
        self.queued.record(key, before, after)
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.sending.is_empty() && self.queued.is_empty()
    }

    pub(crate) fn pending(&self, key: &str) -> bool {
        self.sending.pending(key) || self.queued.pending(key)
    }

    pub(crate) fn begin(&mut self) -> Option<Changes> {
        if self.sending.is_empty() {
            self.sending = std::mem::take(&mut self.queued);
        }
        (!self.sending.is_empty()).then(|| self.sending.clone())
    }

    pub(crate) fn acknowledge(&mut self) {
        self.sending = Changes::default();
    }

    pub(crate) fn reconcile(&mut self, current: &Preferences) -> bool {
        self.sending.reconcile(&mut self.queued, current)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::{Grouping, ServerState};
    use serde_json::json;
    const DEVICE: Uuid = Uuid::from_u128(1);
    const KEY: &str = "sidebar.grouping";

    fn saved() -> PreferenceEdits {
        let mut changes = PreferenceEdits::default();
        changes.bind(DEVICE);
        changes
            .record(KEY, Some(json!("machine")), Some(json!("project")))
            .unwrap();
        changes
    }

    fn reopen(edits: PreferenceEdits, device: Uuid) -> PreferenceEdits {
        let mut value: PreferenceEdits =
            serde_json::from_slice(&serde_json::to_vec(&edits).unwrap()).unwrap();
        value.bind(device);
        value
    }

    #[test]
    fn changing_back_while_a_write_is_unconfirmed_keeps_both_steps_after_restart() {
        let mut edits = saved();
        let first = edits.begin().unwrap();
        edits
            .record(KEY, Some(json!("project")), Some(json!("machine")))
            .unwrap();
        let mut restored = reopen(edits, DEVICE);
        let retried = restored.begin().unwrap();
        assert_eq!(
            serde_json::to_value(first).unwrap(),
            serde_json::to_value(retried).unwrap()
        );
        restored.acknowledge();
        assert!(restored.pending(KEY));
        let mut remaining = reopen(restored, DEVICE);
        assert_eq!(
            serde_json::to_value(remaining.begin().unwrap()).unwrap(),
            json!({KEY:["project","machine"]})
        );
        remaining.acknowledge();
        assert!(remaining.is_empty());
    }

    #[test]
    fn reversing_an_edit_before_any_network_attempt_cancels_it_locally() {
        let mut edits = saved();
        edits
            .record(KEY, Some(json!("project")), Some(json!("machine")))
            .unwrap();
        assert!(reopen(edits, DEVICE).begin().is_none());
    }

    #[test]
    fn replacing_the_device_does_not_replay_the_old_devices_writes() {
        assert!(reopen(saved(), Uuid::from_u128(2)).is_empty());
    }

    #[test]
    fn damaged_edits_are_isolated_from_other_preferences() {
        let mut data = json!({"grouping":"machine","grouping_explicit":true});
        for invalid in [
            Value::Null,
            json!({"device":DEVICE,"queued":{"private":[null,"bad"]}}),
        ] {
            data["preference_edits"] = invalid;
            let restored: ServerState = serde_json::from_value(data.clone()).unwrap();
            assert_eq!(restored.grouping, Grouping::Machine);
            assert!(restored.grouping_explicit);
            assert!(restored.preference_edits.is_empty());
            assert!(
                serde_json::to_value(restored)
                    .unwrap()
                    .get("preference_edits")
                    .is_none()
            );
        }
    }
}
