use crate::clipboard::shareable;
use std::{
    hash::{BuildHasher, RandomState},
    sync::{Arc, Weak},
};

pub(super) struct Changes {
    version: u64,
    remote: Option<Weak<String>>,
    hash: RandomState,
    written: Option<u64>,
}

pub(super) enum Change<'a> {
    None,
    Read,
    Write(&'a Arc<String>),
}

impl Changes {
    pub fn new(version: u64) -> Self {
        Self {
            version,
            remote: None,
            hash: RandomState::new(),
            written: None,
        }
    }

    pub fn next<'a>(&self, version: u64, latest: Option<&'a Arc<String>>) -> Change<'a> {
        if self.version != version {
            return Change::Read;
        }
        if let Some(text) = latest
            && self
                .remote
                .as_ref()
                .is_none_or(|old| !old.ptr_eq(&Arc::downgrade(text)))
        {
            return Change::Write(text);
        }
        Change::None
    }

    pub fn wrote(&mut self, text: &Arc<String>) {
        self.remote = Some(Arc::downgrade(text));
        self.written = Some(self.hash.hash_one(text.as_str()));
    }

    pub fn read(
        &mut self,
        version: u64,
        latest: Option<&Arc<String>>,
        text: Option<String>,
    ) -> Option<String> {
        self.version = version;
        self.remote = latest.map(Arc::downgrade);
        let echo = self.written.take();
        text.filter(|text| shareable(text) && echo != Some(self.hash.hash_one(text.as_str())))
    }
}

#[cfg(test)]
mod tests;
