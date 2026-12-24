use super::*;
use std::sync::OnceLock;

pub(super) struct Account {
    pub connection: Option<Lookup<Connection>>,
    cloud: Option<CloudSession>,
    profile: OnceLock<Result<Profile, Failure>>,
}

pub(super) struct Profile {
    pub user: User,
    pub providers: Lookup<Vec<Provider>>,
    pub agents: Option<Lookup<Agents>>,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Failure {
    Expired,
    Unavailable,
}

pub(super) enum State<'a> {
    SignedOut,
    Verifying,
    Failed(&'a Failure),
    Verified(&'a Profile),
}

pub(super) struct Lookup<T> {
    result: Arc<OnceLock<Result<T, ()>>>,
    _task: Task<()>,
}

trait AccountContext {
    fn fetch<T: DeserializeOwned + Send + Sync + 'static>(
        &mut self,
        cloud: &CloudSession,
        path: &'static str,
    ) -> Lookup<T>;

    fn session_expired(&mut self, event: CloudSessionExpired);
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Connection {
    pub connected: bool,
    pub state: Option<String>,
    pub managed_by: Option<String>,
}

#[derive(Deserialize)]
struct Session {
    user: User,
}

#[derive(Deserialize)]
pub(super) struct User {
    id: String,
    pub name: Option<String>,
    pub email: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Provider {
    provider_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Agents {
    pub apps: Vec<Agent>,
    pub mcp_url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Agent {
    pub client_id: String,
    pub name: String,
    pub connected_at: Option<String>,
}

impl Account {
    pub fn new(connection: Option<Lookup<Connection>>, cloud: Option<CloudSession>) -> Self {
        Self {
            connection,
            cloud,
            profile: OnceLock::new(),
        }
    }

    pub fn state(&self) -> State<'_> {
        match self.profile.get() {
            Some(Ok(profile)) => State::Verified(profile),
            Some(Err(error)) => State::Failed(error),
            None if self.cloud.is_some() => State::Verifying,
            None => State::SignedOut,
        }
    }

    pub fn verify(self: &Arc<Self>, cx: &mut Context<SettingsPane>) -> Option<Task<()>> {
        let request = self.session_request()?;
        let scope = Arc::downgrade(self);
        Some(desktop_ui::run(
            cx,
            verify_user(request),
            move |pane, result, cx| {
                let agents = pane
                    .features(cx)
                    .is_some_and(FeatureFlags::connected_agents);
                if Self::finish(&scope, pane.cloud.as_ref(), result, agents, cx) {
                    pane.loading = None;
                }
            },
        ))
    }

    fn session_request(&self) -> Option<reqwest::RequestBuilder> {
        self.cloud
            .as_ref()
            .map(|cloud| cloud.request(Method::GET, "auth/get-session"))
    }

    fn finish(
        scope: &Weak<Self>,
        current: Option<&CloudSession>,
        result: Result<Option<User>>,
        agents: bool,
        cx: &mut impl AccountContext,
    ) -> bool {
        let Some(account) = scope.upgrade() else {
            return false;
        };
        let Some(cloud) = &account.cloud else {
            return false;
        };
        if !current.is_some_and(|current| cloud.same_login(current)) {
            return false;
        }
        account.profile.get_or_init(|| {
            let profile = match result {
                Ok(Some(user)) => Ok(Profile {
                    user,
                    providers: cx.fetch(cloud, "auth/list-accounts"),
                    agents: (agents && account.connection.is_some())
                        .then(|| cx.fetch(cloud, "connected-agents")),
                }),
                Ok(None) => Err(Failure::Expired),
                Err(error) if rejected(&error) => Err(Failure::Expired),
                Err(_) => Err(Failure::Unavailable),
            };
            if matches!(profile, Err(Failure::Expired)) {
                cx.session_expired(cloud.expired());
            }
            profile
        });
        true
    }

    pub fn disconnect_request(scope: &Weak<Self>, id: &str) -> Option<reqwest::RequestBuilder> {
        let account = scope.upgrade()?;
        let profile = account.profile.get()?.as_ref().ok()?;
        let agents = profile.agents.as_ref()?.get()?.as_ref().ok()?;
        let agent = agents
            .apps
            .iter()
            .find(|agent| agent.client_id == id && agent.can_disconnect())?;
        let path = format!("connected-agents/{}", segment(&agent.client_id));
        Some(account.cloud.as_ref()?.request(Method::DELETE, &path))
    }
}

async fn verify_user(request: reqwest::RequestBuilder) -> Result<Option<User>> {
    let response = desktop_core::checked(request.send().await?).await?;
    decode_session(&response.bytes().await?)
}

fn decode_session(bytes: &[u8]) -> Result<Option<User>> {
    let Some(session) = serde_json::from_slice::<Option<Session>>(bytes)? else {
        return Ok(None);
    };
    ensure!(!session.user.id.trim().is_empty(), "Missing Cloud user");
    Ok(Some(session.user))
}

fn rejected(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<desktop_core::ServerError>()
        .is_some_and(|error| error.status == reqwest::StatusCode::UNAUTHORIZED)
}

impl AccountContext for Context<'_, SettingsPane> {
    fn fetch<T: DeserializeOwned + Send + Sync + 'static>(
        &mut self,
        cloud: &CloudSession,
        path: &'static str,
    ) -> Lookup<T> {
        let cloud = cloud.clone();
        Lookup::start(self, async move { cloud.get(path).await })
    }

    fn session_expired(&mut self, event: CloudSessionExpired) {
        self.emit(event);
    }
}

impl<T: Send + Sync + 'static> Lookup<T> {
    pub fn start(
        cx: &mut Context<SettingsPane>,
        work: impl Future<Output = Result<T>> + Send + 'static,
    ) -> Self {
        let result = Arc::new(OnceLock::new());
        let target = Arc::downgrade(&result);
        let task = desktop_ui::run(cx, work, move |_, response, _| {
            if let Some(target) = target.upgrade() {
                let _ = target.set(response.map_err(|_| ()));
            }
        });
        Self {
            result,
            _task: task,
        }
    }

    pub fn get(&self) -> Option<&Result<T, ()>> {
        self.result.get()
    }
}

impl Provider {
    pub fn names(linked: &[Provider]) -> impl Iterator<Item = &'static str> {
        [
            ("github", "GitHub"),
            ("apple", "Apple"),
            ("credential", "Email and Password"),
        ]
        .into_iter()
        .filter_map(move |(id, name)| linked.iter().any(|p| p.provider_id == id).then_some(name))
    }
}

impl Agent {
    pub fn can_disconnect(&self) -> bool {
        !matches!(self.client_id.trim(), "" | "." | "..")
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
