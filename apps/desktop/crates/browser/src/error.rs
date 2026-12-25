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
        let host = match (target.host_str(), target.port()) {
            (Some(name), Some(port)) => format!("{name}:{port}"),
            (Some(name), None) => name.to_owned(),
            _ => "the server".into(),
        };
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
            Failure::Unreachable => (
                "Can’t Connect to Server",
                format!("Your machine can’t reach {host}."),
            ),
            Failure::Interrupted => (
                "Connection Interrupted",
                format!("The connection to {host} was lost."),
            ),
            #[cfg(target_os = "macos")]
            Failure::Insecure => (
                "Can’t Connect Securely",
                format!("A secure connection to {host} couldn’t be established."),
            ),
            Failure::Http(502) => (
                "Page Isn’t Working",
                format!("{host} can’t handle this request right now."),
            ),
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
        let reason = Failure::proxy(response.failure.as_deref()?)?;
        Some(Self::load(reason, &url))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_local_request_shows_its_port_without_disclosing_the_page_path() {
        let page = Url::parse("http://127.0.0.1:4317/private/path?account=hidden").unwrap();
        let error = PageError::load(Failure::Refused, &page);
        assert_eq!(error.detail, "127.0.0.1:4317 refused to connect.");
    }

    #[test]
    fn an_unexplained_empty_gateway_response_is_not_an_offline_machine() {
        let page = Url::parse("https://project.test/private").unwrap();
        let error = PageError::load(Failure::Http(502), &page);
        assert_eq!(error.title, "Page Isn’t Working");
        assert!(!error.detail.contains("private"));
    }
}
