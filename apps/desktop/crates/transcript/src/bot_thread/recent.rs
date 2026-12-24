use super::{Details, history::Log};
use crate::model::History;
use std::{collections::VecDeque, sync::Arc};

const THREADS: usize = 8;
const TURNS: usize = 512;
const TEXT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Default)]
pub(crate) struct Recent(VecDeque<Saved>);

pub(crate) struct Saved {
    pub(super) thread: Arc<Details>,
    pub(super) log: Log,
    bytes: usize,
}

impl Recent {
    pub(super) fn take(&mut self, id: &str) -> Option<Box<Saved>> {
        let index = self.0.iter().position(|entry| entry.thread.id == id)?;
        self.0.remove(index).map(Box::new)
    }

    pub(super) fn remember(&mut self, thread: Arc<Details>, history: &History) {
        self.0.retain(|entry| entry.thread.id != thread.id);
        let mut bytes = 0;
        let turns = history
            .turns
            .iter()
            .rev()
            .take(TURNS)
            .take_while(|turn| {
                let item = &turn.item;
                let text = turn
                    .response()
                    .map_or(item.text.as_str(), |(_, message)| &message.text);
                if item.session_id != thread.bot.session_id || bytes + text.len() > TEXT_BYTES {
                    return false;
                }
                bytes += text.len();
                true
            })
            .map(|turn| (turn.item.sequence, turn.clone()))
            .collect();
        let log = Log::retained(turns, history);
        if log.len() == 0 {
            return;
        }
        self.0.push_front(Saved { thread, log, bytes });
        let mut total = 0;
        let mut count = 0;
        let keep = self
            .0
            .iter()
            .take(THREADS)
            .take_while(|saved| {
                total += saved.bytes;
                count += saved.log.len();
                total <= TEXT_BYTES && count <= TURNS
            })
            .count();
        self.0.truncate(keep);
    }
}
