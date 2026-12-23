//! Codevisor Cloud account settings, authentication and machine approvals.
mod actions;
mod api;
mod approval;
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
mod roster;
mod session;
#[cfg(test)]
mod test_support;
#[cfg(feature = "relay")]
mod trust;
mod view;

use api::{Agent, Agents, Cloud, Provider, Token, User};
use approval::{Approval, Decision};
use email::Step;
use error::{Problem, Result};
use forms::Form;
use gpui::{App, Context, EventEmitter, FocusHandle, Focusable, Task, Window};
use identity::Identity;
pub use identity::Identity as DeviceIdentity;
use links::{Callback, DeviceLink, Origin};
use local::Local;
use std::{pin::Pin, sync::Arc};
use url::Url;

type LoadIdentity =
    Arc<dyn Fn() -> Pin<Box<dyn Future<Output = anyhow::Result<Identity>> + Send>> + Send + Sync>;

pub fn canonical_origin(address: &str) -> Option<String> {
    Some(Origin::parse(address).ok()?.as_str().to_owned())
}

pub fn persistent_origin(address: &str) -> bool {
    Origin::parse(address)
        .is_ok_and(|origin| !origin.is_local() && origin.as_str().starts_with("https://"))
}

#[derive(Clone)]
pub enum AccountEvent {
    SignedIn {
        origin: String,
        token: String,
    },
    /// Both remote events use the authenticated Cloud deviceId.
    ConnectRemote {
        machine_id: String,
        client: desktop_core::Client,
    },
    DisconnectRemote(String),
    SignedOut,
    Close,
}
impl std::fmt::Debug for AccountEvent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::SignedIn { .. } => "SignedIn [redacted]",
            Self::ConnectRemote { .. } => "ConnectRemote [redacted]",
            Self::DisconnectRemote(_) => "DisconnectRemote [redacted]",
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
    scheme: String,
    cloud: Option<Cloud>,
    pending_restore: Option<Token>,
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
struct Browser {
    link: bool,
    left: bool,
    grace: Option<Task<()>>,
}

impl AccountPane {
    /// Retain this entity while signed in. Tokens and device keys are in memory only.
    pub fn new(origin: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut pane = Self {
            origin: Origin::parse(&origin),
            scheme: if cfg!(debug_assertions) {
                "codevisor-dev"
            } else {
                "codevisor"
            }
            .into(),
            cloud: None,
            pending_restore: None,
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
        cx.observe_window_activation(window, |pane, window, cx| {
            let Some(wait) = &mut pane.browser else {
                return;
            };
            if !window.is_window_active() {
                wait.left = true;
                wait.grace = None
            } else if wait.left && wait.grace.is_none() {
                wait.grace = Some(cx.spawn(async move |weak, cx| {
                    cx.background_executor()
                        .timer(std::time::Duration::from_secs(2))
                        .await;
                    let _ = weak.update(cx, |p, cx| {
                        p.browser = None;
                        cx.notify()
                    });
                }));
            }
        })
        .detach();
        pane.discover(cx);
        pane
    }

    /// Supply a host-managed identity before the first sign-in or token restore.
    /// Otherwise this pane generates a device identity for its own lifetime.
    pub fn set_device_identity(&mut self, identity: DeviceIdentity) -> bool {
        if self.identity.is_some() || self.committing {
            return false;
        }
        self.identity = Some(Arc::new(identity));
        true
    }

    /// Consult the credential store only after the user's token has been verified.
    pub fn set_device_loader<F, Fut>(&mut self, load: F)
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = anyhow::Result<Identity>> + Send + 'static,
    {
        self.load_identity = Some(Arc::new(move || Box::pin(load())));
    }

    /// Set the exact registered scheme before starting browser authentication.
    pub fn set_callback_scheme(&mut self, scheme: &str) -> bool {
        if self.browser.is_some() || !links::valid_scheme(scheme) {
            return false;
        }
        self.scheme = scheme.to_owned();
        true
    }
    /// Only supply an app-trusted local server, never an arbitrary forwarded connection.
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

    /// Returns true for a consumed handoff or device review. Never log the URL.
    pub fn handle_url(&mut self, raw: &str, cx: &mut Context<Self>) -> bool {
        let Ok(url) = Url::parse(raw) else {
            return false;
        };
        if let Some(callback) = Callback::parse(&url, &self.scheme) {
            let Some(wait) = self.browser.take() else {
                return false;
            };
            self.complete_browser(callback, wait.link, cx);
            cx.notify();
            return true;
        }
        let Some(link) = DeviceLink::parse(&url) else {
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

    // Dropping the handle cancels both the GPUI callback and its Tokio work.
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
            Provider::GitHub | Provider::Apple => {
                let scheme = self.scheme.clone();
                let token = self.session.as_ref().map(|s| s.token.clone());
                let link = token.is_some();
                self.run(
                    cx,
                    async move {
                        let ott = match token {
                            Some(token) => Some(cloud.link_token(&token).await?),
                            None => None,
                        };
                        cloud
                            .origin
                            .browser_url(&scheme, provider, ott.as_ref().map(Token::value))
                    },
                    move |pane, result, cx| match result {
                        Ok(url) => {
                            pane.browser = Some(Browser {
                                link,
                                left: false,
                                grace: None,
                            });
                            cx.open_url(url.as_str())
                        }
                        Err(e) => pane.fail(e, cx),
                    },
                );
            }
            _ => {}
        }
    }

    fn complete_browser(&mut self, callback: Callback, link: bool, cx: &mut Context<Self>) {
        let Some(cloud) = self.cloud.clone() else {
            return;
        };
        let Callback::Token(ott) = callback else {
            self.error = Some(if link { Problem::Link } else { Problem::SignIn });
            return;
        };
        self.run(
            cx,
            async move { cloud.verify(ott).await },
            move |pane, result, cx| {
                if !link {
                    pane.adopt(result, cx);
                    return;
                }
                match (&pane.session, result) {
                    (Some(session), Ok(token)) if token.value() == session.token.value() => {
                        pane.accounts(cx)
                    }
                    _ => pane.error = Some(Problem::Link),
                }
            },
        );
    }
}
