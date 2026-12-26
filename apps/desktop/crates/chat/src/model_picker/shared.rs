mod runtime;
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
    runtime: runtime::Runtime,
    entries: VecDeque<Arc<Lookup>>,
}

#[derive(PartialEq, Eq)]
struct Query {
    cwd: Option<String>,
    account: Option<(String, String)>,
    harness: Option<String>,
}

impl Query {
    fn directory(cwd: Option<&str>) -> Self {
        Self {
            cwd: cwd.map(str::to_owned),
            account: None,
            harness: None,
        }
    }

    fn chat(scope: &Scope) -> Option<Self> {
        scope.fresh.then(|| Self {
            cwd: Some(scope.cwd.clone()),
            harness: None,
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
            && self.harness.as_ref().is_none_or(
                |id| matches!(catalog.harnesses.as_slice(), [one] if one.harness.id == *id),
            )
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
    response: OnceCell<Result<Catalog, Arc<anyhow::Error>>>,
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
                    return Err(Arc::new(anyhow::anyhow!(
                        "Model list changed. Refresh models to try again."
                    )));
                }
                let mut catalog = load.await.map_err(Arc::new)?;
                catalog.preferred_only = self.query.harness.is_some();
                catalog.validated_at = Some(Instant::now());
                catalog.generation = Some(self.generation.clone());
                Ok(catalog)
            })
            .await;
        result
            .as_ref()
            .cloned()
            .map_err(|error| anyhow::Error::new(SharedError(error.clone())))
    }
}

#[derive(Debug)]
struct SharedError(Arc<anyhow::Error>);

impl std::fmt::Display for SharedError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:#}", self.0)
    }
}

impl std::error::Error for SharedError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(self.0.as_ref().as_ref())
    }
}

impl Directories {
    fn preferred(&self, cwd: Option<&str>, harness: &str) -> Option<Query> {
        if harness.is_empty() || harness.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return None;
        }
        let full = Query::directory(cwd);
        if self.entries.iter().any(|entry| {
            entry.query == full
                && (entry.response.get().is_some() || Arc::strong_count(entry) > 1)
                && entry.reusable()
        }) {
            return None;
        }
        Some(Query {
            harness: Some(harness.to_owned()),
            ..full
        })
    }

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
        self.runtime = runtime::Runtime::default();
    }
}

impl Catalog {
    pub(crate) fn generation(client: &Client, cx: &mut App) -> Option<Weak<()>> {
        cx.default_global::<Connections>()
            .0
            .get(&client.connection_id())
            .map(|entries| Arc::downgrade(&entries.generation))
    }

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
        Self::shared(client, Query::directory(cwd), cx)
    }

    pub fn preferred_directory(
        client: &Client,
        cwd: Option<&str>,
        key: &(String, String),
        cx: &mut App,
    ) -> Option<impl Future<Output = anyhow::Result<Self>> + Send + use<>> {
        let directories = cx
            .default_global::<Connections>()
            .0
            .get(&client.connection_id())?;
        let query = directories.preferred(cwd, &key.0)?;
        let lookup = Self::shared(client, query, cx);
        let key = key.clone();
        Some(async move {
            let catalog = lookup.await?;
            anyhow::ensure!(
                catalog.matches_preference(&key),
                "Preferred model unavailable"
            );
            Ok(catalog)
        })
    }

    pub fn preferred_only(&self) -> bool {
        self.preferred_only
    }

    fn matches_preference(&self, key: &(String, String)) -> bool {
        matches!(self.harnesses.as_slice(), [one] if !one.inspection_failed)
            && self.find(key).is_some()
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
        let path = super::capability_path(
            query.cwd.as_deref(),
            query.harness.as_deref(),
            &Default::default(),
        );
        let lookup = cx
            .default_global::<Connections>()
            .0
            .get_mut(&client.connection_id())
            .map(|entries| entries.lookup(query));
        async move {
            let load = client.get::<Self>(&path);
            match lookup {
                Some(entry) => entry.read(load).await,
                None => load.await,
            }
        }
    }
}

#[cfg(test)]
mod tests;
