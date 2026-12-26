mod actions;
mod api;
mod approval;
mod browser;
mod email;
mod error;
mod forms;
mod identity;
mod links;
mod local;
mod pin_file;
pub use pin_file::clear_machine_trust;
#[cfg(feature = "relay")]
mod pins;
mod realtime;
#[cfg(feature = "relay")]
mod remote;
mod restore;
mod roster;
mod session;
#[cfg(test)]
mod test_support;
#[cfg(feature = "relay")]
mod trust;
mod view;

pub use api::SessionIdentity;
use api::{Agent, Agents, Cloud, Provider, Token, User};
use approval::{Approval, Decision};
use browser::Browser;
use email::Step;
use error::{Problem, Result};
use forms::Form;
use gpui::{App, Context, EventEmitter, FocusHandle, Focusable, Task, Window};
use identity::Identity;
pub use identity::Identity as DeviceIdentity;
use links::{Callback, DeviceLink, Origin};
use local::Local;
use restore::Restore;
pub use roster::Sandbox as SandboxDevice;
use std::{pin::Pin, sync::Arc};
use url::Url;

type LoadIdentity =
    Arc<dyn Fn() -> Pin<Box<dyn Future<Output = anyhow::Result<Identity>> + Send>> + Send + Sync>;

pub fn canonical_origin(address: &str) -> Option<String> {
    Some(Origin::parse(address).ok()?.as_str().to_owned())
}

pub fn persistent_origin(address: &str) -> bool {
    Origin::parse(address).is_ok_and(|origin| origin.is_persistent())
}

#[derive(Clone, Default, Eq, PartialEq)]
pub struct MachineAccess {
    pub local_device_id: Option<String>,
    pub labels: std::collections::BTreeMap<String, MachineLabel>,
    pub changed_keys: std::collections::BTreeSet<String>,
    pub connectable: std::collections::BTreeSet<String>,
    pub verified_keys: std::collections::BTreeMap<String, String>,
    pub sandboxes: std::collections::BTreeMap<String, SandboxDevice>,
}

#[derive(Clone, Eq, PartialEq)]
pub struct MachineLabel {
    pub server: Option<String>,
    pub name: String,
    pub icon: Option<String>,
}

#[cfg(not(feature = "relay"))]
impl AccountPane {
    pub fn machine_access(&self) -> Option<MachineAccess> {
        None
    }

    pub fn registered_key(&self, _: &str) -> Option<&str> {
        None
    }

    pub fn owns_connection(&self, _: &str, _: desktop_core::ConnectionId) -> bool {
        false
    }

    pub fn connection_sandbox(&self, _: &str, _: desktop_core::ConnectionId) -> Option<&str> {
        None
    }

    pub fn reject_relay_identity(
        &mut self,
        _: &str,
        _: desktop_core::ConnectionId,
        _: &mut Context<Self>,
    ) -> bool {
        false
    }

    pub fn forget_machine(&mut self, _: &str, _: &mut Context<Self>) -> bool {
        false
    }

    pub fn can_resume_machine(&self, _: &str) -> bool {
        false
    }

    pub fn reconnect_candidates(&self) -> Vec<String> {
        Vec::new()
    }

    pub fn reconnect_machine(&mut self, _: &str, _: &mut Context<Self>) -> bool {
        false
    }

    pub fn review_machine_key(&mut self, _: &str, _: &mut Context<Self>) -> bool {
        false
    }

    pub fn connect_machine(&mut self, _: &str, _: Option<&str>, _: &mut Context<Self>) -> bool {
        false
    }
}

#[derive(Clone)]
pub struct SandboxInterruption {
    pub connection: desktop_core::ConnectionId,
    pub device: String,
    pub server: String,
    pub owner_device: String,
    pub sandbox: String,
    pub provider: String,
    pub public_key: String,
}

#[derive(Clone)]
pub enum AccountEvent {
    SignedIn {
        origin: String,
        token: String,
    },
    Restored {
        origin: String,
        token: String,
    },
    ConnectRemote {
        machine_id: String,
        client: desktop_core::Client,
    },
    DisconnectRemote(String),
    SandboxInterrupted(SandboxInterruption),
    SignedOut,
    Close,
}
impl std::fmt::Debug for AccountEvent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::SignedIn { .. } => "SignedIn [redacted]",
            Self::Restored { .. } => "Restored [redacted]",
            Self::ConnectRemote { .. } => "ConnectRemote [redacted]",
            Self::DisconnectRemote(_) => "DisconnectRemote [redacted]",
            Self::SandboxInterrupted(_) => "SandboxInterrupted [redacted]",
            Self::SignedOut => "SignedOut",
            Self::Close => "Close",
        })
    }
}
impl EventEmitter<AccountEvent> for AccountPane {}
impl Focusable for AccountPane {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

pub struct AccountPane {
    origin: Result<Origin>,
    scheme: Option<String>,
    cloud: Option<Cloud>,
    restore: Restore,
    local: Option<Local>,
    identity: Option<Arc<Identity>>,
    load_identity: Option<LoadIdentity>,
    session: Option<Session>,
    #[cfg(feature = "relay")]
    direct_paths: bool,
    page: Page,
    approval: Option<Approval>,
    show_agents: bool,
    browser: Option<Browser>,
    job: Option<Task<()>>,
    committing: bool,
    error: Option<Problem>,
    focus: FocusHandle,
}
struct Session {
    token: Token,
    user: User,
    local_machine: Option<local::LocalMachine>,
    roster: roster::Roster,
    #[cfg(feature = "relay")]
    remotes: remote::Remotes,
    _hub: Task<()>,
    hub_error: Option<Problem>,
    refresh: Option<Task<()>>,
    refresh_error: Option<Problem>,
    roster_retry: Option<session::RosterRetry>,
}
enum Page {
    Home,
    Email(Form),
    EnterCode(Form),
    Accounts(Option<Vec<Provider>>),
    Agents(Option<Agents>),
    Disconnect(Agent),
    #[cfg(feature = "relay")]
    Trust(pins::Review),
    Delete,
}

impl AccountPane {
    pub fn new(origin: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut pane = Self {
            origin: Origin::parse(&origin),
            scheme: None,
            cloud: None,
            restore: Restore::default(),
            local: None,
            identity: None,
            load_identity: None,
            session: None,
            #[cfg(feature = "relay")]
            direct_paths: false,
            page: Page::Home,
            approval: None,
            show_agents: false,
            browser: None,
            job: None,
            committing: false,
            error: None,
            focus: cx.focus_handle(),
        };
        cx.observe_window_activation(window, Self::browser_activation)
            .detach();
        pane.discover(cx);
        pane
    }

    fn can_persist(&self) -> bool {
        self.origin.as_ref().is_ok_and(Origin::is_persistent)
    }

    pub fn set_device_identity(&mut self, identity: DeviceIdentity) -> bool {
        if !self.can_persist() || self.identity.is_some() || self.committing {
            return false;
        }
        self.identity = Some(Arc::new(identity));
        true
    }

    pub fn set_device_loader<F, Fut>(&mut self, load: F)
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = anyhow::Result<Identity>> + Send + 'static,
    {
        if self.can_persist() {
            self.load_identity = Some(Arc::new(move || Box::pin(load())));
        }
    }

    pub fn set_callback_scheme(&mut self, scheme: &str) -> bool {
        if self.busy() && self.cloud.is_some() || !links::valid_scheme(scheme) {
            return false;
        }
        self.scheme = Some(scheme.to_owned());
        true
    }
    pub fn set_local_client(&mut self, client: desktop_core::Client) -> bool {
        if self.session.is_some() || self.committing {
            return false;
        }
        self.local = Local::trusted(client);
        self.local.is_some()
    }
    pub fn set_connected_agents_enabled(&mut self, enabled: bool, cx: &mut Context<Self>) {
        self.show_agents = enabled;
        if !enabled
            && matches!(self.page, Page::Agents(_) | Page::Disconnect(_))
            && !self.committing
        {
            self.home()
        }
        cx.notify();
    }

    pub fn handle_url(&mut self, raw: &str, cx: &mut Context<Self>) -> bool {
        if self.receive_link(raw, cx) {
            return true;
        }
        let Some(link) = DeviceLink::parse(raw) else {
            return false;
        };
        if !matches!(self.page, Page::Home)
            || self.approval.is_some()
            || self.browser.is_some()
            || self.cloud.is_some() && self.job.is_some()
        {
            return false;
        }
        self.review(link, cx);
        true
    }
    fn busy(&self) -> bool {
        self.job.is_some() || self.browser.is_some()
    }

    fn run<T: Send + 'static>(
        &mut self,
        cx: &mut Context<Self>,
        future: impl Future<Output = Result<T>> + Send + 'static,
        finish: impl FnOnce(&mut Self, Result<T>, &mut Context<Self>) + 'static,
    ) {
        self.error = None;
        self.job = Some(desktop_ui::run(
            cx,
            async move { Ok(future.await) },
            move |p, result, cx| {
                p.job = None;
                p.committing = false;
                finish(p, result.unwrap_or(Err(Problem::Network)), cx);
            },
        ));
        cx.notify();
    }

    fn sign_in(&mut self, provider: Provider, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let Some(cloud) = self.cloud.clone() else {
            return;
        };
        if !cloud.providers.contains(&provider) {
            return;
        }
        if self.session.is_none() {
            self.cancel_restore(cx);
        }
        self.error = None;
        match provider {
            Provider::Email if self.session.is_none() => {
                self.email(Step::SignIn, String::new(), window, cx)
            }
            Provider::Dev if self.session.is_none() => self.run(
                cx,
                async move {
                    api::send(
                        cloud
                            .post("/dev/login")
                            .header("content-type", "application/json")
                            .body(""),
                    )
                    .await?
                    .session()
                },
                Self::adopt,
            ),
            Provider::GitHub | Provider::Apple => self.browser_sign_in(cloud, provider, cx),
            _ => {}
        }
    }
}
