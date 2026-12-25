use super::*;
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Publisher(String);

impl Publisher {
    pub(crate) fn id(&self) -> &str {
        &self.0
    }

    pub(in crate::plugins) fn parse(value: &str) -> Option<Self> {
        (value.len() <= 200
            && value
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            && value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.')))
        .then(|| Self(value.to_ascii_lowercase()))
    }

    pub(in crate::plugins) fn plugin(id: &str) -> Option<Self> {
        let (publisher, name) = id.split_once('/')?;
        if id.len() > 200
            || name.is_empty()
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        {
            return None;
        }
        Self::parse(publisher)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Preferences {
    blocked_publishers: Vec<String>,
}

#[derive(Default)]
struct List {
    next: u64,
    accepted: u64,
    blocked: Arc<BTreeSet<Publisher>>,
}

#[derive(Clone, Default)]
pub(crate) struct Store(Arc<Mutex<List>>);

impl Store {
    pub(super) fn blocked(&self, publisher: &Publisher) -> Option<bool> {
        let list = self.0.lock().unwrap();
        (list.accepted != 0).then(|| list.blocked.contains(publisher))
    }

    pub(in crate::plugins) fn snapshot(&self) -> Arc<BTreeSet<Publisher>> {
        self.0.lock().unwrap().blocked.clone()
    }

    pub(super) fn begin(&self) -> u64 {
        let mut list = self.0.lock().unwrap();
        list.next += 1;
        list.next
    }

    pub(super) fn accept(&self, ticket: u64, values: Vec<String>) {
        let blocked = values
            .iter()
            .filter_map(|value| Publisher::parse(value))
            .collect();
        let mut list = self.0.lock().unwrap();
        if ticket > list.accepted {
            list.accepted = ticket;
            list.blocked = Arc::new(blocked);
        }
    }

    pub(in crate::plugins) fn confirm(&self, publisher: &Publisher, block: bool) {
        let mut list = self.0.lock().unwrap();
        list.next += 1;
        list.accepted = list.next;
        let blocked = Arc::make_mut(&mut list.blocked);
        if block {
            blocked.insert(publisher.clone());
        } else {
            blocked.remove(publisher);
        }
    }
}

impl CloudSession {
    pub(in crate::plugins) async fn load_publishers(&self) -> Result<()> {
        let ticket = self.publishers.begin();
        let prefs: Preferences = self.get("plugins/preferences").await?;
        self.publishers.accept(ticket, prefs.blocked_publishers);
        Ok(())
    }

    pub(super) async fn set_blocked(&self, publisher: &Publisher, block: bool) -> Result<()> {
        let response = self.publisher_request(publisher, block).send().await?;
        let receipt: Value = desktop_core::checked(response).await?.json().await?;
        anyhow::ensure!(receipt["ok"] == true, "Publisher update not confirmed");
        self.publishers.confirm(publisher, block);
        Ok(())
    }
}
