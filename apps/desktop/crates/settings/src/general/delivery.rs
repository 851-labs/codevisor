use super::{Action, Choices, Client, Result, SETTINGS, Synced, SystemTime, UNIX_EPOCH};
use desktop_core::ConnectionId;
use serde_json::json;
use std::sync::{Arc, Weak};

pub(super) struct Live {
    connection: ConnectionId,
    document: Arc<Synced>,
    pub choices: Choices,
}

impl Live {
    pub async fn load(client: Client) -> Result<Self> {
        let document = client.get(SETTINGS).await?;
        Ok(Self {
            connection: client.connection_id(),
            choices: Choices::read(&document)?,
            document: Arc::new(document),
        })
    }

    pub fn save(&self, changes: Choices, pending: Choices) -> Action {
        let connection = self.connection;
        let view = Arc::downgrade(&self.document);
        Action::with_client(move |pane, client, cx| {
            if client.connection_id() != connection
                || view.strong_count() == 0
                || pane.preferences.offline_choices.pending != pending
            {
                pane.message =
                    Some("Settings changed. Review the latest choices and try again.".into());
                return;
            }
            pane.run(cx, apply(client, view.clone(), changes), move |pane, outcome, cx| {
                if pane.client().is_none_or(|client| client.connection_id() != connection) {
                    return;
                }
                match outcome {
                    Outcome::Saved(confirmed) => {
                        let local = &mut pane.preferences.offline_choices;
                        local.last_seen = Some(confirmed);
                        local.discard(pending);
                        pane.saved(cx);
                        if !pending.empty() {
                            pane.message = Some("Your settings are up to date.".into());
                        }
                    }
                    Outcome::Conflict => {
                        pane.reload(cx);
                        pane.message = Some("A newer change was received. Review the latest settings and try again.".into());
                    }
                    Outcome::Retired => {}
                }
            });
        })
    }
}

enum Outcome {
    Saved(Choices),
    Conflict,
    Retired,
}

async fn apply(client: Client, view: Weak<Synced>, changes: Choices) -> Result<Outcome> {
    let current = client.get(SETTINGS).await?;
    client.verify_connection().await?;
    let Some(shown) = view.upgrade() else {
        return Ok(Outcome::Retired);
    };
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
    let device = uuid::Uuid::new_v4().to_string();
    let Ok(entries) = changes.updates(&shown, &current, now, &device) else {
        return Ok(Outcome::Conflict);
    };
    let result = if entries.is_empty() {
        current
    } else {
        client.put(SETTINGS, &json!({"entries": entries})).await?
    };
    let confirmed = Choices::read(&result)?;
    Ok(if confirmed.with(changes) == confirmed {
        Outcome::Saved(confirmed)
    } else {
        Outcome::Conflict
    })
}
