use super::{Access, Change};
use desktop_transcript::{PreviewKind, SavedPreview};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_AGE: u64 = 30 * 24 * 60 * 60;
const MAX_RECORDS: usize = 64;
pub(super) const MAX_BYTES: usize = 4 * 1024 * 1024;

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Library(VecDeque<Record>);

#[derive(Serialize, Deserialize)]
struct Record {
    access: Access,
    session: String,
    kind: PreviewKind,
    at: u64,
    snapshot: SavedPreview,
}

pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

impl Record {
    fn valid(&self, time: u64) -> bool {
        time.checked_sub(self.at).is_some_and(|age| age < MAX_AGE)
            && !self.session.trim().is_empty()
            && self.session.len() <= 256
            && !self.snapshot.is_empty()
            && self.snapshot.is_valid()
    }
}

impl Library {
    pub(super) fn trim(&mut self, time: u64) -> bool {
        let count = self.0.len();
        self.0.truncate(MAX_RECORDS);
        self.0.retain(|record| record.valid(time));
        self.0.len() != count
    }

    pub(super) fn remove(&mut self, change: &Change) -> bool {
        let count = self.0.len();
        self.0.retain(|r| !change.removes(&r.access, &r.session));
        self.0.len() != count
    }

    pub(super) fn read(
        &mut self,
        access: &Access,
        session: &str,
        kind: PreviewKind,
        time: u64,
    ) -> (Option<SavedPreview>, bool) {
        let Some(index) = self
            .0
            .iter()
            .position(|entry| &entry.access == access && entry.session == session)
        else {
            return (None, false);
        };
        let mut entry = self.0.remove(index).unwrap();
        if entry.kind != kind || !entry.valid(time) {
            return (None, true);
        }
        let changed = index != 0 || time != entry.at;
        entry.at = time;
        let preview = entry.snapshot.clone();
        self.0.push_front(entry);
        (Some(preview), changed)
    }

    pub(super) fn save(
        &mut self,
        access: Access,
        session: String,
        kind: PreviewKind,
        snapshot: SavedPreview,
        time: u64,
    ) {
        self.0
            .retain(|r| r.access != access || r.session != session);
        let entry = Record {
            access,
            session,
            kind,
            snapshot,
            at: time,
        };
        if entry.valid(time) {
            self.0.push_front(entry);
            self.0.truncate(MAX_RECORDS);
        }
    }

    pub(super) fn encode(&mut self) -> anyhow::Result<Vec<u8>> {
        let mut output = vec![b'['];
        for (i, entry) in self.0.iter().enumerate() {
            let before = output.len();
            if i > 0 {
                output.push(b',');
            }
            serde_json::to_writer(&mut output, entry)?;
            if output.len() >= MAX_BYTES {
                output.truncate(before);
                self.0.truncate(i);
                break;
            }
        }
        output.push(b']');
        Ok(output)
    }
}
