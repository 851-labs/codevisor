use super::{failure::Failure, files::Prepared, snapshot::Page};
use crate::git::{Scope, Snapshot};
use anyhow::{Result, ensure};
use desktop_core::Client;
use std::sync::Arc;

pub(super) enum Load {
    Refresh,
    Poll,
    Select(Option<String>),
}

pub(super) enum Display {
    Loading,
    Ready(Page),
    Failed(Failure),
}

pub(super) struct Changes {
    pub display: Display,
    target: Option<String>,
    generation: u64,
}

#[derive(Clone, Copy)]
pub(super) struct Ticket {
    generation: u64,
    quiet: bool,
}

pub(super) struct Request {
    pub ticket: Ticket,
    target: Option<String>,
    previous: Arc<Prepared>,
    known: Option<Arc<Snapshot>>,
    local: Option<Arc<Snapshot>>,
}

impl Changes {
    pub fn new(target: Option<String>) -> Self {
        Self {
            display: Display::Loading,
            target,
            generation: 0,
        }
    }

    pub fn page(&self) -> Option<&Page> {
        match &self.display {
            Display::Ready(page) => Some(page),
            _ => None,
        }
    }

    pub fn begin(&mut self, load: Load) -> Option<Request> {
        if matches!(load, Load::Refresh) && matches!(self.display, Display::Failed(_)) {
            self.display = Display::Loading;
        }
        let quiet = matches!(load, Load::Poll);
        let local = if let Load::Select(target) = load {
            let page = self.page()?;
            if target == self.target || target.as_deref().is_some_and(|path| !page.contains(path)) {
                return None;
            }
            let data = page.data.clone();
            self.target = target;
            Some(data)
        } else {
            None
        };
        self.generation = self.generation.wrapping_add(1);
        let page = self.page();
        Some(Request {
            ticket: Ticket {
                generation: self.generation,
                quiet,
            },
            target: self.target.clone(),
            previous: page.map(|page| page.prepared.clone()).unwrap_or_default(),
            known: page.filter(|_| quiet).map(|page| page.data.clone()),
            local,
        })
    }

    pub fn finish(&mut self, ticket: Ticket, result: Result<Option<Page>>) -> bool {
        if ticket.generation != self.generation {
            return false;
        }
        match result {
            Ok(Some(page)) => {
                self.target.clone_from(&page.target);
                self.display = Display::Ready(page);
            }
            Ok(None) => {}
            Err(_) if ticket.quiet && self.page().is_some() => {}
            Err(error) => self.display = Display::Failed(Failure::from(error)),
        }
        true
    }
}

impl Request {
    fn revision(&self) -> Option<&str> {
        self.known.as_ref().map(|data| data.revision.as_str())
    }

    fn matches_known(&self, data: &Snapshot) -> bool {
        self.known.as_ref().is_some_and(|known| {
            known.revision == data.revision
                && known.repository_root == data.repository_root
                && known.base == data.base
        })
    }

    fn retry_full(&mut self, data: &Snapshot) -> bool {
        if !data.unchanged || self.known.is_none() || self.matches_known(data) {
            return false;
        }
        self.known = None;
        true
    }

    pub async fn run(
        mut self,
        client: Client,
        scope: Scope,
        cwd: String,
        base: Option<String>,
    ) -> Result<Option<Page>> {
        let data = match self.local.take() {
            Some(data) => data,
            None => {
                let query = scope.query(&cwd, base.as_deref(), self.revision());
                let mut data = super::failure::fetch(&client, &query).await?;
                if self.retry_full(&data) {
                    let full = scope.query(&cwd, base.as_deref(), None);
                    data = super::failure::fetch(&client, &full).await?;
                }
                Arc::new(data)
            }
        };
        if data.files.is_empty() {
            return self.prepare(data);
        }
        tokio::task::spawn_blocking(move || self.prepare(data)).await?
    }

    fn prepare(self, data: Arc<Snapshot>) -> Result<Option<Page>> {
        if data.unchanged {
            ensure!(
                self.matches_known(&data),
                "Missing Git comparison for this revision"
            );
            return Ok(None);
        }
        Page::prepare(data, self.target, &self.previous).map(Some)
    }
}

#[cfg(test)]
mod tests;
