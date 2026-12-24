use crate::{location, platform::WebView};
use anyhow::Result;
use desktop_core::{Client, background};
use futures::{FutureExt, channel::oneshot, future::Shared, lock::Mutex};
use gpui::Global;
use serde::{Deserialize, Serialize};
use std::{
    cell::Cell,
    collections::BTreeMap,
    rc::{Rc, Weak},
    sync::Arc,
    time::{Duration, Instant},
};

type Jar = BTreeMap<String, Cookie>;
type Revisions = BTreeMap<String, u64>;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
    pub same_site: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires: Option<f64>,
}

impl Cookie {
    fn key(&self) -> String {
        let host = self.domain.trim_start_matches('.').to_ascii_lowercase();
        serde_json::to_string(&[&host, &self.path, &self.name])
            .expect("cookie key consists of strings")
    }

    fn valid(&self) -> bool {
        !self.domain.is_empty()
            && !self.domain.contains(['\0', '\r', '\n', '/', '@', '#', '?'])
            && self.path.starts_with('/')
            && self.name.len() + self.value.len() <= 16_384
            && matches!(
                self.same_site.as_str(),
                "none" | "strict" | "lax" | "unspecified"
            )
    }

    fn mapped(mut self, to_native: bool) -> Self {
        let host = self.domain.trim_start_matches('.');
        let prefix = if self.domain.starts_with('.') {
            "."
        } else {
            ""
        };
        let address = if host == "::1" { "[::1]" } else { host };
        let Some(url) = location::navigation(&format!("http://{address}/")) else {
            return self;
        };
        let target = if to_native && !cfg!(target_os = "windows") {
            location::proxied(&url)
        } else {
            url
        };
        if let Some(domain) = target.host_str() {
            self.domain = format!("{prefix}{domain}");
        }
        self
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Mutation {
    key: String,
    expected_revision: u64,
    cookie: Option<Cookie>,
}

#[derive(Serialize)]
struct Exchange {
    mutations: Vec<Mutation>,
}

#[derive(Deserialize)]
struct Entry {
    key: String,
    revision: u64,
    cookie: Option<Cookie>,
}

#[derive(Deserialize)]
struct Snapshot {
    entries: Vec<Entry>,
}

#[derive(Serialize)]
pub struct Change {
    pub previous: Option<Cookie>,
    pub cookie: Option<Cookie>,
}

#[derive(Default)]
pub struct Profiles(BTreeMap<String, Registration>);
impl Global for Profiles {}

impl Profiles {
    pub fn get(&mut self, key: &str) -> Profile {
        let entry = self.0.entry(key.to_owned()).or_default();
        Profile {
            sync: Rc::downgrade(&entry.sync),
            retired: entry.retired.clone(),
        }
    }

    pub fn retire(&mut self, key: &str) {
        self.0.remove(key);
    }
}

struct Registration {
    sync: Rc<CookieSync>,
    retired: Shared<oneshot::Receiver<()>>,
    _lifetime: oneshot::Sender<()>,
}

impl Default for Registration {
    fn default() -> Self {
        let (lifetime, retired) = oneshot::channel();
        Self {
            sync: Rc::default(),
            retired: retired.shared(),
            _lifetime: lifetime,
        }
    }
}

#[derive(Default)]
struct CookieSync {
    state: Mutex<Arc<State>>,
    last_poll: Cell<Option<Instant>>,
}

#[derive(Clone)]
pub struct Profile {
    sync: Weak<CookieSync>,
    retired: Shared<oneshot::Receiver<()>>,
}

#[derive(Default)]
struct State {
    baseline: Jar,
    revisions: Revisions,
    initialized: bool,
    generation: u64,
}

struct Plan {
    next: State,
    changes: BTreeMap<String, Change>,
}

impl Profile {
    pub(crate) fn is_active(&self) -> bool {
        self.retired.clone().now_or_never().is_none()
    }

    pub async fn generation(&self) -> u64 {
        let Some(sync) = self.sync.upgrade() else {
            return 0;
        };
        sync.state.lock().await.generation
    }

    pub fn loaded_generation(&self) -> Option<u64> {
        let sync = self.sync.upgrade()?;
        Some(sync.state.try_lock()?.generation)
    }

    pub async fn poll(&self, view: &WebView, client: &Client, interval: Duration) {
        let Some(sync) = self.sync.upgrade() else {
            return;
        };
        if sync
            .last_poll
            .get()
            .is_some_and(|last| last.elapsed() < interval)
            || sync.state.try_lock().is_none()
        {
            return;
        }
        let _ = self.synchronize(view, client).await;
    }

    pub async fn synchronize(&self, view: &WebView, client: &Client) -> Result<u64> {
        let sync = self
            .sync
            .upgrade()
            .ok_or_else(|| anyhow::anyhow!("Browser profile reset"))?;
        self.while_active(sync.synchronize(view, client)).await
    }

    pub async fn while_active<T>(&self, work: impl Future<Output = Result<T>>) -> Result<T> {
        futures::select_biased! {
            _ = self.retired.clone().fuse() => anyhow::bail!("Browser profile reset"),
            result = work.fuse() => result,
        }
    }
}

impl CookieSync {
    async fn synchronize(&self, view: &WebView, client: &Client) -> Result<u64> {
        let mut current = self.state.lock().await;
        self.last_poll.set(Some(Instant::now()));
        let state = current.clone();
        let local = read(view).await?;
        let request = client.clone();
        let (local, snapshot) = background(async move {
            let exchange = state.exchange(&local);
            let snapshot: Snapshot = request.post("/v1/browser/state/cookies", &exchange).await?;
            Ok((local, snapshot))
        })
        .await?;

        let prior = current.clone();
        let pending = background(async move { Ok(prior.plan(local, snapshot)) }).await?;
        let Plan {
            mut next,
            mut changes,
        } = pending;
        if !changes.is_empty() {
            let now = read(view).await?;
            changes.retain(|key, change| now.get(key) == change.previous.as_ref());
        }
        if !changes.is_empty() {
            let keys: Vec<_> = changes.keys().cloned().collect();
            let native = changes
                .into_values()
                .map(|change| Change {
                    previous: change.previous.map(|c| c.mapped(true)),
                    cookie: change.cookie.map(|c| c.mapped(true)),
                })
                .collect();
            view.apply_cookies(native).await?;
            let normalized = read(view).await?;
            for key in keys {
                if let Some(value) = normalized.get(&key) {
                    next.baseline.insert(key, value.clone());
                } else {
                    next.baseline.remove(&key);
                }
            }
            next.generation += 1;
        }
        let generation = next.generation;
        *current = Arc::new(next);
        Ok(generation)
    }
}

async fn read(view: &WebView) -> Result<Jar> {
    let values = view.read_cookies().await?;
    background(async move {
        Ok(values
            .into_iter()
            .filter(Cookie::valid)
            .map(|c| c.mapped(false))
            .map(|cookie| (cookie.key(), cookie))
            .collect())
    })
    .await
}

impl State {
    fn exchange(&self, local: &Jar) -> Exchange {
        let mut mutations = Vec::new();
        if self.initialized {
            let changed = local
                .keys()
                .chain(self.baseline.keys().filter(|k| !local.contains_key(*k)));
            for key in changed {
                if local.get(key) != self.baseline.get(key) && key.len() <= 8192 {
                    mutations.push(Mutation {
                        key: key.clone(),
                        expected_revision: self.revisions.get(key).copied().unwrap_or_default(),
                        cookie: local.get(key).cloned(),
                    });
                }
            }
        }
        Exchange { mutations }
    }

    fn plan(&self, local: Jar, snapshot: Snapshot) -> Plan {
        let mut changes = BTreeMap::new();
        let mut revisions = Revisions::new();
        for entry in snapshot.entries {
            if entry
                .cookie
                .as_ref()
                .is_some_and(|c| !c.valid() || c.key() != entry.key)
            {
                continue;
            }
            let previous = local.get(&entry.key);
            let remote_changed = self.revisions.get(&entry.key) != Some(&entry.revision);
            let local_changed = self.baseline.get(&entry.key) != previous;
            if (remote_changed || local_changed) && previous != entry.cookie.as_ref() {
                changes.insert(
                    entry.key.clone(),
                    Change {
                        previous: previous.cloned(),
                        cookie: entry.cookie,
                    },
                );
            }
            revisions.insert(entry.key, entry.revision);
        }
        let mut baseline = local;
        if !self.initialized {
            baseline.retain(|key, _| revisions.contains_key(key));
        }
        Plan {
            next: State {
                baseline,
                revisions,
                initialized: true,
                generation: self.generation,
            },
            changes,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cookie(value: &str) -> Cookie {
        Cookie {
            name: "id".into(),
            domain: ".Site.Test".into(),
            path: "/a/b".into(),
            value: value.into(),
            secure: true,
            http_only: true,
            same_site: "strict".into(),
            expires: None,
        }
    }

    #[tokio::test]
    async fn reset_cancels_an_inflight_exchange_and_reopens_without_deletion_mutations() {
        let mut profiles = Profiles::default();
        let old = profiles.get("first");
        let other = profiles.get("second");
        for profile in [&old, &other] {
            let stored = cookie("saved");
            let state = State {
                baseline: Jar::from([(stored.key(), stored.clone())]),
                revisions: Revisions::from([(stored.key(), 7)]),
                initialized: true,
                generation: 9,
            };
            let sync = profile.sync.upgrade().unwrap();
            *sync.state.lock().await = Arc::new(state);
        }
        let (release, pending) = oneshot::channel::<()>();
        let mut exchange = std::pin::pin!(old.while_active(async { Ok(pending.await?) }));
        assert!(futures::poll!(&mut exchange).is_pending());
        profiles.retire("first");
        release.send(()).unwrap();
        assert!(exchange.await.is_err());
        assert_eq!(old.loaded_generation(), None);
        assert_eq!(other.loaded_generation(), Some(9));

        let fresh = profiles.get("first");
        assert_eq!(fresh.loaded_generation(), Some(0));
        let sync = fresh.sync.upgrade().unwrap();
        assert!(
            sync.state
                .lock()
                .await
                .exchange(&Jar::new())
                .mutations
                .is_empty()
        );
    }

    #[test]
    fn initial_read_does_not_upload_until_the_machine_baseline_is_known() {
        let local = cookie("browser");
        let jar = Jar::from([(local.key(), local)]);
        let state = State::default();
        assert!(state.exchange(&jar).mutations.is_empty());
        let plan = state.plan(jar.clone(), Snapshot { entries: vec![] });
        let body = serde_json::to_value(plan.next.exchange(&jar)).unwrap();
        let mutation = &body["mutations"][0];
        assert_eq!(mutation["key"], r#"["site.test","/a/b","id"]"#);
        assert_eq!(mutation["expectedRevision"], 0);
        assert_eq!(mutation["cookie"]["httpOnly"], true);
        assert!(mutation["cookie"].get("expires").is_none());
    }

    #[test]
    fn conflicts_resolve_in_favor_of_the_machine_and_deletion_carries_its_revision() {
        let local = cookie("before");
        let key = local.key();
        let snapshot = |revision| Snapshot {
            entries: vec![Entry {
                key: key.clone(),
                revision,
                cookie: Some(cookie("machine")),
            }],
        };
        let plan = State::default().plan(Jar::from([(key.clone(), local)]), snapshot(7));
        let change = plan.changes.get(&key).unwrap();
        assert_eq!(change.previous, Some(cookie("before")));
        assert_eq!(change.cookie, Some(cookie("machine")));
        let deletion = serde_json::to_value(plan.next.exchange(&Jar::new())).unwrap();
        assert_eq!(deletion["mutations"][0]["cookie"], serde_json::Value::Null);
        assert_eq!(deletion["mutations"][0]["expectedRevision"], 7);
        let later = plan
            .next
            .plan(Jar::from([(key.clone(), cookie("late"))]), snapshot(9));
        assert_eq!(later.changes[&key].cookie, Some(cookie("machine")));
    }

    #[test]
    fn aliases_are_private_to_the_native_store() {
        let mut c = cookie("v");
        c.domain = ".ipv4-127-0-0-2.proxy.localhost".into();
        assert_eq!(c.mapped(false).key(), r#"["127.0.0.2","/a/b","id"]"#);
        let mut c = cookie("v");
        c.domain = "localhost".into();
        assert_eq!(
            c.mapped(true).domain,
            if cfg!(target_os = "windows") {
                "localhost"
            } else {
                "proxy.localhost"
            }
        );
    }
}
