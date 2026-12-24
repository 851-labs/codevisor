use serde::Deserialize;
use std::{collections::BTreeMap, fmt, ops::Deref, sync::Arc};

#[derive(Clone, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BotMessagePreview {
    pub text: String,
    #[serde(default)]
    pub attachment_names: Vec<String>,
}

impl fmt::Debug for BotMessagePreview {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BotMessagePreview").finish_non_exhaustive()
    }
}

#[derive(Clone, Default, Deserialize, Eq, PartialEq)]
#[serde(from = "BTreeMap<String, String>")]
pub struct ConfigSelections(Arc<BTreeMap<String, String>>);

impl From<BTreeMap<String, String>> for ConfigSelections {
    fn from(values: BTreeMap<String, String>) -> Self {
        Self(Arc::new(values))
    }
}

impl Deref for ConfigSelections {
    type Target = BTreeMap<String, String>;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl fmt::Debug for ConfigSelections {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ConfigSelections").finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use crate::navigation::Navigation;
    use serde_json::json;

    #[test]
    fn bot_message_and_config_survive_navigation_updates_without_entering_debug_output() {
        let mut row = json!({
            "id":"chat", "projectId":"project", "harnessId":"cli", "title":"Chat", "createdAt":""
        });
        let mut nav: Navigation = serde_json::from_value(json!({
            "eventCursor":1, "projects":[], "sessions":[row], "workspaces":[], "panes":[], "checkouts":[]
        })).unwrap();
        let legacy = nav.session("chat").unwrap();
        assert!(legacy.latest_bot_message.is_none());
        assert!(legacy.config_selections.is_none());
        assert!(!legacy.pending_plan_approval && !legacy.talking_to_agent);

        row["latestBotMessage"] = json!({
            "text":"  private\nanswer  ", "attachmentNames":["secret.pdf", "notes.txt"]
        });
        row["configSelections"] = json!({"private-key":"selected-value"});
        row["pendingPlanApproval"] = json!(true);
        row["talkingToAgent"] = json!(true);
        nav.apply(
            serde_json::from_value(json!({
                "eventCursor":2, "projects":[], "sessions":[row], "workspaces":[], "panes":[],
                "checkouts":[], "deleted":[]
            }))
            .unwrap(),
        );

        let session = nav.session("chat").unwrap();
        let preview = session.latest_bot_message.as_ref().unwrap();
        assert_eq!(preview.text, "  private\nanswer  ");
        assert_eq!(preview.attachment_names, ["secret.pdf", "notes.txt"]);
        assert_eq!(
            session.config_selections.as_ref().unwrap()["private-key"],
            "selected-value"
        );
        assert!(session.pending_plan_approval && session.talking_to_agent);
        let debug = format!("{nav:#?}");
        for private in [
            "answer",
            "secret.pdf",
            "notes.txt",
            "private-key",
            "selected-value",
        ] {
            assert!(!debug.contains(private));
        }
    }
}
