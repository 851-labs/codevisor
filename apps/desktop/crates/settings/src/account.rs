mod profile;
mod view;

use super::*;
use crate::lookup::Lookup;
use anyhow::ensure;
use profile::Account;
use reqwest::{
    Method,
    header::{AUTHORIZATION, HeaderValue},
};
use serde::de::DeserializeOwned;
use std::sync::{Arc, Weak};
use url::Url;

#[derive(Clone)]
pub struct CloudSession {
    login: Arc<()>,
    pub(super) publishers: plugins::publishers::Store,
    origin: String,
    authorization: HeaderValue,
    http: reqwest::Client,
}

#[derive(Clone)]
pub struct CloudSessionExpired {
    login: Weak<()>,
}

impl CloudSessionExpired {
    pub fn matches(&self, session: &CloudSession) -> bool {
        self.login.ptr_eq(&Arc::downgrade(&session.login))
    }
}

impl std::fmt::Debug for CloudSessionExpired {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CloudSessionExpired")
    }
}

impl EventEmitter<CloudSessionExpired> for SettingsPane {}

impl CloudSession {
    pub fn new(origin: &str, token: &str) -> Result<Self> {
        ensure!(action::safe_link(origin), "Use a secure Cloud origin.");
        let url = Url::parse(origin)?;
        ensure!(
            url.path() == "/" && url.query().is_none() && url.fragment().is_none(),
            "Enter only the Cloud origin."
        );
        ensure!(!token.trim().is_empty(), "A signed-in session is required.");
        let mut authorization = HeaderValue::from_str(&format!("Bearer {}", token.trim()))?;
        authorization.set_sensitive(true);
        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(25));
        if matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")) {
            builder = builder.no_proxy();
        }
        let http = builder.build()?;
        Ok(Self {
            login: Arc::new(()),
            publishers: Default::default(),
            origin: url.origin().ascii_serialization(),
            authorization,
            http,
        })
    }

    fn same_login(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.login, &other.login)
    }

    pub(super) fn login_key(&self) -> Weak<()> {
        Arc::downgrade(&self.login)
    }

    fn expired(&self) -> CloudSessionExpired {
        CloudSessionExpired {
            login: Arc::downgrade(&self.login),
        }
    }

    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        self.http
            .request(method, format!("{}/api/{path}", self.origin))
            .header(AUTHORIZATION, self.authorization.clone())
    }

    pub(super) fn runner_update_request(
        &self,
        sandbox: &str,
        apply: bool,
    ) -> Result<reqwest::RequestBuilder> {
        ensure!(
            !matches!(sandbox, "" | "." | "..")
                && sandbox
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')),
            "Invalid sandbox identifier."
        );
        let suffix = if apply { "/apply" } else { "" };
        Ok(self.request(
            Method::POST,
            &format!("sandboxes/{}/update{suffix}", segment(sandbox)),
        ))
    }

    pub(super) fn plugin_consent_request(&self) -> reqwest::RequestBuilder {
        self.request(Method::POST, "plugins/consent")
    }

    pub(super) fn publisher_request(
        &self,
        publisher: &plugins::publishers::Publisher,
        block: bool,
    ) -> reqwest::RequestBuilder {
        self.request(
            if block { Method::PUT } else { Method::DELETE },
            &format!("plugins/publishers/{}", segment(publisher.id())),
        )
    }

    pub(super) fn plugin_policy_request(&self) -> reqwest::RequestBuilder {
        self.http.get(format!("{}/plugins/policy", self.origin))
    }

    async fn send(&self, method: Method, path: &str) -> Result<reqwest::Response> {
        let response = self.request(method, path).send().await?;
        desktop_core::checked(response).await
    }

    pub(super) async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        Ok(self.send(Method::GET, path).await?.json().await?)
    }
}

impl SettingsPane {
    pub fn set_cloud_session(&mut self, session: Option<CloudSession>, cx: &mut Context<Self>) {
        let changed = match (&self.cloud, &session) {
            (Some(old), Some(new)) => !old.same_login(new),
            (None, None) => false,
            _ => true,
        };
        self.cloud = session;
        if changed {
            self.set_update_cloud(self.cloud.clone(), cx);
        }
        match self.history.current {
            Page::Catalog | Page::BlockedPublishers if changed => self.open_current(cx),
            Page::Tab(SettingsTab::Account) if changed => self.open_current(cx),
            Page::Tab(SettingsTab::Account) if !self.busy() => self.reload(cx),
            Page::Catalog | Page::BlockedPublishers if !self.busy() => self.reload(cx),
            _ => cx.notify(),
        }
    }

    pub(super) fn reload_account(&mut self, client: Option<Client>, cx: &mut Context<Self>) {
        self.loaded_agents = self
            .features(cx)
            .is_some_and(FeatureFlags::connected_agents);
        let connection =
            client.map(|client| Lookup::start(cx, async move { client.get("/v1/cloud").await }));
        let account = Arc::new(Account::new(connection, self.cloud.clone()));
        self.loading = account.verify(cx);
        self.screen = Some(Box::new(account));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_plugin_policy_and_private_consent_use_distinct_cloud_routes() {
        let session = CloudSession::new("https://cloud.example.test:8443", "test").unwrap();
        let policy = session.plugin_policy_request().build().unwrap();
        assert_eq!(policy.method(), Method::GET);
        assert_eq!(
            policy.url().as_str(),
            "https://cloud.example.test:8443/plugins/policy"
        );
        assert!(!policy.headers().contains_key(AUTHORIZATION));

        let consent = session.plugin_consent_request().build().unwrap();
        assert_eq!(consent.method(), Method::POST);
        assert_eq!(
            consent.url().as_str(),
            "https://cloud.example.test:8443/api/plugins/consent"
        );
        assert_eq!(consent.headers()[AUTHORIZATION], "Bearer test");
    }

    #[test]
    fn cloud_credentials_require_a_trusted_origin_and_a_separate_session() {
        for origin in [
            "http://example.com",
            "https://user@example.com",
            "https://example.com/path",
            "https://example.com/?token=value",
            "file:///info",
        ] {
            assert!(CloudSession::new(origin, "token").is_err());
        }
        assert!(CloudSession::new("https://example.com", " ").is_err());
        assert!(CloudSession::new("https://example.com", "bad\nvalue").is_err());
    }
}
