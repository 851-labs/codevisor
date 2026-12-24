use super::Catalog;
use crate::config::Scope;
use desktop_core::{Client, ConnectionId};
use gpui::{App, Context, Global};
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Weak},
    time::Instant,
};
use tokio::sync::OnceCell;

const MAX_DIRECTORIES: usize = 8;

#[derive(Default)]
struct Connections(HashMap<ConnectionId, Directories>);

impl Global for Connections {}

#[derive(Default)]
struct Directories {
    owner: Arc<()>,
    generation: Arc<()>,
    entries: VecDeque<Arc<Lookup>>,
}

#[derive(PartialEq, Eq)]
struct Query {
    cwd: Option<String>,
    account: Option<(String, String)>,
}

impl Query {
    fn chat(scope: &Scope) -> Option<Self> {
        scope.fresh.then(|| Self {
            cwd: Some(scope.cwd.clone()),
            account: scope
                .account
                .as_ref()
                .map(|id| (scope.harness.clone(), id.clone())),
        })
    }

    fn reusable(&self, catalog: &Catalog) -> bool {
        !catalog.stale()
            && catalog.has_models()
            && !catalog.harnesses.iter().any(|cap| cap.inspection_failed)
            && self.account.as_ref().is_none_or(|(harness, account)| {
                catalog.capability(harness).is_some_and(|cap| {
                    cap.harness.available() && cap.harness.active_id() == Some(account)
                })
            })
    }
}

struct Lookup {
    query: Query,
    generation: Weak<()>,
    response: OnceCell<Result<Catalog, String>>,
}

impl Lookup {
    fn reusable(&self) -> bool {
        match self.response.get() {
            None => true,
            Some(Ok(catalog)) => self.query.reusable(catalog),
            Some(Err(_)) => false,
        }
    }

    async fn read(
        &self,
        load: impl Future<Output = anyhow::Result<Catalog>>,
    ) -> anyhow::Result<Catalog> {
        let result = self
            .response
            .get_or_init(|| async {
                if self.generation.upgrade().is_none() {
                    return Err("Model list changed. Refresh models to try again.".to_owned());
                }
                let mut catalog = load.await.map_err(|error| format!("{error:#}"))?;
                catalog.validated_at = Some(Instant::now());
                catalog.generation = Some(self.generation.clone());
                Ok(catalog)
            })
            .await;
        result.clone().map_err(anyhow::Error::msg)
    }
}

impl Directories {
    fn lookup(&mut self, query: Query) -> Arc<Lookup> {
        self.entries.retain(|item| item.reusable());
        let entry = self
            .entries
            .iter()
            .position(|e| e.query == query)
            .and_then(|index| self.entries.remove(index))
            .unwrap_or_else(|| {
                Arc::new(Lookup {
                    query,
                    generation: Arc::downgrade(&self.generation),
                    response: OnceCell::new(),
                })
            });
        self.entries.push_front(entry.clone());
        self.entries.truncate(MAX_DIRECTORIES);
        entry
    }

    fn invalidate(&mut self) {
        self.generation = Arc::default();
        self.entries.clear();
    }
}

impl Catalog {
    pub fn register<T: 'static>(client: &Client, cx: &mut Context<T>) {
        if client.is_runner() {
            return;
        }
        let id = client.connection_id();
        let directories = Directories::default();
        let owner = Arc::downgrade(&directories.owner);
        cx.default_global::<Connections>().0.insert(id, directories);
        cx.on_release(move |_, cx| {
            if owner.upgrade().is_some() {
                Self::retire(Some(id), cx);
            }
        })
        .detach();
    }

    pub fn retire(connection: Option<ConnectionId>, cx: &mut App) {
        let connections = &mut cx.default_global::<Connections>().0;
        if let Some(id) = connection {
            connections.remove(&id);
        } else {
            connections.clear();
        }
    }

    pub fn expire(connection: Option<ConnectionId>, cx: &mut App) {
        for (id, directories) in &mut cx.default_global::<Connections>().0 {
            if connection.is_none_or(|connection| *id == connection) {
                directories.invalidate();
            }
        }
    }

    pub fn current(&self) -> bool {
        self.generation
            .as_ref()
            .is_none_or(|epoch| epoch.upgrade().is_some())
    }

    pub fn forget_directory(client: &Client, cwd: Option<&str>, cx: &mut App) {
        if let Some(directories) = cx
            .default_global::<Connections>()
            .0
            .get_mut(&client.connection_id())
        {
            directories
                .entries
                .retain(|item| item.query.cwd.as_deref() != cwd);
        }
    }

    pub fn directory(
        client: &Client,
        cwd: Option<&str>,
        cx: &mut App,
    ) -> impl Future<Output = anyhow::Result<Self>> + Send + use<> {
        Self::shared(
            client,
            Query {
                cwd: cwd.map(str::to_owned),
                account: None,
            },
            cx,
        )
    }

    pub(crate) fn for_chat(
        client: &Client,
        scope: &Scope,
        cx: &mut App,
    ) -> Option<impl Future<Output = anyhow::Result<Self>> + Send + use<>> {
        Some(Self::shared(client, Query::chat(scope)?, cx))
    }

    pub(crate) fn include_other_harnesses(&mut self, all: Self, selected: &str) {
        self.validated_at = all.validated_at;
        self.generation = all.generation;
        self.harnesses.extend(
            all.harnesses
                .into_iter()
                .filter(|cap| cap.harness.id != selected),
        );
    }

    fn shared(
        client: &Client,
        query: Query,
        cx: &mut App,
    ) -> impl Future<Output = anyhow::Result<Self>> + Send + use<> {
        let client = client.clone();
        let cwd = query.cwd.clone();
        let lookup = cx
            .default_global::<Connections>()
            .0
            .get_mut(&client.connection_id())
            .map(|entries| entries.lookup(query));
        async move {
            let load = Self::load(&client, cwd.as_deref());
            match lookup {
                Some(entry) => entry.read(load).await,
                None => load.await,
            }
        }
    }
}

#[cfg(test)]
mod tests;
