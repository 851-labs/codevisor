use super::{BotSidebar, Origin, routes::Loaded};
use anyhow::{Error, Result};
use desktop_core::ConnectionId;
use desktop_ui::run;
use gpui::{App, Context, Global, Task};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::sync::OnceCell;

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub(super) enum Refresh {
    Navigation,
    Sections,
    Roster,
}

impl Refresh {
    pub fn enqueue(self, queued: &mut Option<Self>) {
        *queued = (*queued).max(Some(self));
    }
}

pub(super) struct Load {
    pub refresh: Refresh,
    batch: Arc<Batch>,
    _task: Task<()>,
}

#[derive(Default)]
struct Batch {
    started: AtomicBool,
    result: OnceCell<Result<Loaded, Arc<Error>>>,
}

#[derive(Eq, Hash, PartialEq)]
struct Key {
    uses_navigation_feed: bool,
    refresh: Refresh,
    profile: Option<PathBuf>,
    connection: ConnectionId,
    server: String,
    instance: Option<String>,
}

#[derive(Default)]
struct Requests(HashMap<Key, Weak<Batch>>);

impl Global for Requests {}

impl Load {
    pub fn start(
        origin: Origin,
        uses_navigation_feed: bool,
        directory: Option<&Path>,
        refresh: Refresh,
        cx: &mut Context<BotSidebar>,
    ) -> Self {
        let key = Key {
            uses_navigation_feed,
            refresh,
            profile: directory.map(Path::to_owned),
            connection: origin.connection(),
            server: origin.machine.id.clone(),
            instance: origin.machine.machine_id.clone(),
        };
        let batch = cx.default_global::<Requests>().share(key);
        let request = batch.clone();
        let source = origin.clone();
        let task = run(
            cx,
            async move { request.fetch(source, refresh, uses_navigation_feed).await },
            move |sidebar, result, cx| {
                if origin.current() {
                    sidebar.receive(origin, result, cx);
                }
            },
        );
        Self {
            refresh,
            batch,
            _task: task,
        }
    }

    pub fn started(&self) -> bool {
        self.batch.started.load(Ordering::Acquire)
    }

    pub fn invalidate(connection: ConnectionId, cx: &mut App) {
        cx.default_global::<Requests>().0.retain(|key, batch| {
            key.connection != connection
                || batch
                    .upgrade()
                    .is_some_and(|request| !request.started.load(Ordering::Acquire))
        });
    }
}

impl Requests {
    fn share(&mut self, key: Key) -> Arc<Batch> {
        self.0.retain(|_, batch| batch.strong_count() > 0);
        if let Some(batch) = self.0.get(&key).and_then(Weak::upgrade)
            && !batch.result.initialized()
        {
            return batch;
        }
        let batch = Arc::new(Batch::default());
        self.0.insert(key, Arc::downgrade(&batch));
        batch
    }
}

impl Batch {
    async fn fetch(
        &self,
        source: Origin,
        refresh: Refresh,
        uses_navigation_feed: bool,
    ) -> Result<Loaded> {
        let response = self
            .result
            .get_or_try_init(|| async {
                self.started.store(true, Ordering::Release);
                let response = source.load(refresh, uses_navigation_feed).await;
                source.check()?;
                Ok::<_, Error>(response.map_err(Arc::new))
            })
            .await?;
        Self::shared_result(response)
    }

    fn shared_result(response: &Result<Loaded, Arc<Error>>) -> Result<Loaded> {
        response.clone().map_err(Error::msg)
    }
}

pub(super) fn original_error(error: &Error) -> &Error {
    error
        .downcast_ref::<Arc<Error>>()
        .map_or(error, Arc::as_ref)
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_core::Client;

    #[test]
    fn sharing_a_roster_read_preserves_the_server_status_for_every_recipient() {
        for code in [401, 403, 404, 410, 429, 503] {
            let failure = desktop_core::ServerError {
                status: reqwest::StatusCode::from_u16(code).unwrap(),
                message: "server response".into(),
            };
            let response = Err(Arc::new(Error::new(failure).context("loading bots")));
            for _ in 0..2 {
                let error = Batch::shared_result(&response).err().unwrap();
                let source = original_error(&error);
                assert_eq!(
                    source
                        .downcast_ref::<desktop_core::ServerError>()
                        .unwrap()
                        .status
                        .as_u16(),
                    code
                );
                assert_eq!(
                    super::super::saved::revoked(source),
                    matches!(code, 401 | 403 | 404 | 410)
                );
            }
        }
    }

    #[test]
    fn bursts_queue_one_refresh_and_preview_changes_never_supersede_bot_metadata() {
        let mut queued = None;
        Refresh::Navigation.enqueue(&mut queued);
        Refresh::Navigation.enqueue(&mut queued);
        assert_eq!(queued, Some(Refresh::Navigation));
        Refresh::Sections.enqueue(&mut queued);
        assert_eq!(queued, Some(Refresh::Sections));
        Refresh::Roster.enqueue(&mut queued);
        Refresh::Sections.enqueue(&mut queued);
        Refresh::Navigation.enqueue(&mut queued);
        assert_eq!(queued.take(), Some(Refresh::Roster));
        assert!(queued.is_none());
    }

    #[test]
    fn only_in_flight_reads_for_the_same_profile_and_connection_are_shared() {
        let client = || {
            Client::new("https://studio.invalid", None)
                .unwrap()
                .connection_id()
        };
        let connection = client();
        let key = |profile: &str, connection| Key {
            refresh: Refresh::Roster,
            uses_navigation_feed: true,
            profile: Some(profile.into()),
            connection,
            server: "studio".into(),
            instance: Some("instance".into()),
        };
        let mut requests = Requests::default();
        let desk = requests.share(key("one", connection));
        let peer = requests.share(key("one", connection));
        let other = requests.share(key("two", connection));
        let reconnected = requests.share(key("one", client()));
        let preview = requests.share(Key {
            refresh: Refresh::Navigation,
            ..key("one", connection)
        });
        let standalone = requests.share(Key {
            uses_navigation_feed: false,
            ..key("one", connection)
        });
        assert!(!Arc::ptr_eq(&desk, &standalone));
        assert!(!Arc::ptr_eq(&desk, &preview));
        assert!(Arc::ptr_eq(&desk, &peer));
        assert!(!Arc::ptr_eq(&desk, &other));
        assert!(!Arc::ptr_eq(&desk, &reconnected));
        assert!(
            desk.result
                .set(Err(Arc::new(Error::msg("offline"))))
                .is_ok()
        );
        let retry = requests.share(key("one", connection));
        assert!(!Arc::ptr_eq(&desk, &retry));
    }
}
