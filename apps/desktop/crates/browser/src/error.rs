use crate::{platform::Failure, plugin};
use desktop_core::{Client, segment};
use serde::Deserialize;
use std::time::Duration;
use url::Url;

pub struct PageError {
    pub title: &'static str,
    pub detail: String,
}

impl PageError {
    pub fn missing_profile() -> Self {
        Self {
            title: "Browser profile unavailable",
            detail: "Reconnect to identify the browser profile for this machine.".into(),
        }
    }

    pub fn plugin(failure: plugin::Failure) -> Self {
        Self {
            title: "Couldn't load this plugin pane",
            detail: failure.message().to_owned(),
        }
    }

    pub fn address() -> Self {
        Self {
            title: "Can’t Open Address",
            detail: "Enter a search term or a web address.".into(),
        }
    }

    pub fn load(reason: Failure, target: &Url) -> Self {
        let host = target.host_str().unwrap_or("the server");
        let (title, detail) = match reason {
            Failure::Dns => (
                "Can’t Find Server",
                format!("Your machine couldn’t find {host}."),
            ),
            Failure::Refused => (
                "Can’t Connect to Server",
                format!("{host} refused to connect."),
            ),
            Failure::Timeout => (
                "Server Not Responding",
                format!("{host} took too long to respond."),
            ),
            Failure::Offline => ("You’re Offline", "Check your internet connection.".into()),
            Failure::Certificate => (
                "Connection Not Private",
                format!("The certificate for {host} isn’t valid."),
            ),
            Failure::Redirects => (
                "Too Many Redirects",
                format!("{host} redirected too many times."),
            ),
            Failure::Unavailable => (
                "Couldn’t Open Page",
                "The embedded browser isn’t available on this system.".into(),
            ),
            Failure::Terminated => ("Couldn’t Open Page", "The page stopped responding.".into()),
            Failure::Unauthorized => (
                "Couldn’t Open Page",
                "The browser connection needs to be refreshed.".into(),
            ),
            Failure::Network | Failure::Http(_) => (
                "Can’t Connect to Server",
                format!("Your machine couldn’t connect to {host}."),
            ),
        };
        Self { title, detail }
    }

    pub async fn diagnose(client: Client, url: Url) -> Option<Self> {
        #[derive(Deserialize)]
        struct Diagnosis {
            failure: Option<String>,
        }

        let authority = format!("{}:{}", url.host_str()?, url.port_or_known_default()?);
        let path = format!(
            "/v1/browser/proxy-failure?authority={}",
            segment(&authority)
        );
        let response = tokio::time::timeout(Duration::from_secs(2), client.get::<Diagnosis>(&path))
            .await
            .ok()?
            .ok()?;
        let reason = match response.failure.as_deref()? {
            "dns" => Failure::Dns,
            "refused" => Failure::Refused,
            "timeout" => Failure::Timeout,
            _ => return None,
        };
        Some(Self::load(reason, &url))
    }
}
