use desktop_core::ConnectionId;
use std::cell::Cell;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct RunnerRead {
    connection: ConnectionId,
    number: u64,
    previous: Option<u64>,
}

impl RunnerRead {
    pub fn rolled_back(self, cursor: u64) -> bool {
        self.previous.is_some_and(|previous| cursor < previous)
    }
}

pub(crate) struct SessionReads {
    connection: Option<ConnectionId>,
    issued: Cell<u64>,
    invalidated: u64,
    last_reset: u64,
    installed: Option<RunnerRead>,
    cursor: Option<u64>,
}

impl SessionReads {
    pub fn new(runner: Option<ConnectionId>) -> Self {
        Self {
            connection: runner,
            issued: Cell::new(0),
            invalidated: 0,
            last_reset: 0,
            installed: None,
            cursor: None,
        }
    }

    pub fn cursor(&self) -> Option<u64> {
        self.cursor
    }

    pub fn begin(&self) -> Option<RunnerRead> {
        let connection = self.connection?;
        let number = self.issued.get() + 1;
        self.issued.set(number);
        Some(RunnerRead {
            connection,
            number,
            previous: self.cursor,
        })
    }

    pub fn accepts(&self, read: Option<RunnerRead>, cursor: Option<u64>) -> bool {
        let rollback = cursor
            .zip(self.cursor)
            .is_some_and(|(next, prior)| next < prior);
        match read {
            Some(read) => {
                Some(read.connection) == self.connection
                    && read.number > self.invalidated
                    && read.number <= self.issued.get()
                    && (!rollback || read.previous == self.cursor)
            }
            None => self.connection.is_none() && !rollback,
        }
    }

    pub fn install(&mut self, read: Option<RunnerRead>, cursor: u64) -> bool {
        if !self.accepts(read, Some(cursor)) {
            return false;
        }
        if let Some(read) = read {
            if read.rolled_back(cursor) {
                self.last_reset = read.number;
                self.invalidated = self.issued.get();
            } else {
                self.invalidated = read.number;
            }
        }
        self.cursor = Some(cursor);
        self.installed = read;
        true
    }

    pub fn current(&self, read: Option<RunnerRead>, cursor: u64) -> bool {
        self.cursor == Some(cursor) && self.installed == read
    }

    pub fn reset_since(&self, read: Option<RunnerRead>) -> bool {
        read.is_some_and(|prior| {
            Some(prior.connection) == self.connection && prior.number < self.last_reset
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_core::Client;

    fn runner() -> SessionReads {
        let client = Client::new("https://example.invalid", None).unwrap();
        SessionReads::new(Some(client.connection_id()))
    }

    #[test]
    fn rollback_invalidates_outstanding_reads_even_if_the_cursor_repeats() {
        let mut reads = runner();
        let first = reads.begin();
        assert!(reads.install(first, 21));
        let late = reads.begin();
        let reset = reads.begin();
        let checking = reads.begin();
        assert!(reset.unwrap().rolled_back(3));
        assert!(reads.install(reset, 3));
        assert!(!reads.install(late, 23));
        assert!(!reads.install(checking, 24));
        assert!(reads.current(reset, 3));
        let fresh = reads.begin();
        assert!(reads.install(fresh, 21));
        assert!(reads.reset_since(first));
        assert!(!reads.reset_since(reset));
        assert!(!reads.current(first, 21));
        assert!(reads.current(fresh, 21));
    }

    #[test]
    fn only_a_current_read_on_the_verified_connection_can_rewind() {
        let mut reads = runner();
        let stale = reads.begin();
        let current = reads.begin();
        assert!(reads.install(current, 12));
        assert!(!reads.install(stale, 4));
        assert!(!reads.install(None, 4));
        let other = runner();
        let fresh = reads.begin();
        let _ = other.begin();
        let _ = other.begin();
        assert!(!reads.install(other.begin(), 4));
        assert!(reads.current(current, 12));
        assert!(reads.install(fresh, 4));
        let mut ordinary = SessionReads::new(None);
        assert!(ordinary.install(None, 12));
        assert!(!ordinary.install(None, 4));
        assert!(!ordinary.install(fresh, 4));
        assert!(ordinary.current(None, 12));
    }

    #[test]
    fn a_read_overlapping_an_advance_cannot_undo_it_without_a_fresh_snapshot() {
        let mut reads = runner();
        let initial = reads.begin();
        assert!(reads.install(initial, 10));
        let advance = reads.begin();
        let overlapping = reads.begin();
        assert!(reads.install(advance, 11));
        assert!(!reads.install(overlapping, 10));
        assert!(reads.current(advance, 11));
        let fresh = reads.begin();
        assert!(reads.install(fresh, 10));
    }
}
