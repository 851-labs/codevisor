use crate::api::Provider;
use crate::error::{Problem, Result};
use url::{Url, form_urlencoded};

#[derive(Clone, Eq, PartialEq)]
pub(crate) struct Origin(Url);

impl Origin {
    pub(crate) fn parse(input: &str) -> Result<Self> {
        let url = Url::parse(input.trim()).map_err(|_| Problem::Origin)?;
        let secure = url.scheme() == "https" || (url.scheme() == "http" && is_loopback(&url));
        if !secure || !clean_authority(&url) || url.path() != "/" || url.query().is_some() {
            return Err(Problem::Origin);
        }
        Ok(Self(url))
    }

    pub(crate) fn is_local(&self) -> bool {
        is_loopback(&self.0)
    }

    pub(crate) fn endpoint(&self, input: &str) -> Result<Self> {
        let endpoint = Self::parse(input)?;
        // Discovery may split the API and realtime services. Do not let it
        // downgrade HTTPS, or cross between a worktree and a remote account.
        if self.is_local() != endpoint.is_local()
            || (self.0.scheme() == "https" && endpoint.0.scheme() != "https")
        {
            return Err(Problem::Origin);
        }
        Ok(endpoint)
    }

    pub(crate) fn as_str(&self) -> &str {
        self.0.as_str().trim_end_matches('/')
    }

    pub(crate) fn host(&self) -> &str {
        &self.0[url::Position::BeforeHost..url::Position::AfterPort]
    }

    pub(crate) fn url(&self, path: &str) -> Url {
        let mut url = self.0.clone();
        url.set_path(path);
        url
    }

    pub(crate) fn websocket(&self) -> Result<Url> {
        let mut url = self.url("/connect");
        let scheme = if url.scheme() == "https" { "wss" } else { "ws" };
        url.set_scheme(scheme).map_err(|_| Problem::Origin)?;
        Ok(url)
    }

    pub(crate) fn browser_url(
        &self,
        scheme: &str,
        provider: Provider,
        link_token: Option<&str>,
    ) -> Result<Url> {
        let social = match provider {
            Provider::GitHub => "github",
            Provider::Apple => "apple",
            _ => return Err(Problem::SignIn),
        };
        if !valid_scheme(scheme) {
            return Err(Problem::SignIn);
        }
        if let Some(token) = link_token {
            let mut url = self.url(&format!("/auth/connect/{social}"));
            url.query_pairs_mut().append_pair("app", scheme);
            // Cloud consumes this once from location.hash, never from the query.
            let fragment = form_urlencoded::Serializer::new(String::new())
                .append_pair("ott", token)
                .finish();
            url.set_fragment(Some(&fragment));
            return Ok(url);
        }
        let mut url = self.url(&format!("/login/{social}"));
        url.set_query(Some(&format!("redirect=/auth/handoff%3Fapp%3D{scheme}")));
        Ok(url)
    }
}

fn is_loopback(url: &Url) -> bool {
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
}

fn clean_authority(url: &Url) -> bool {
    url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
}

/// Must match nativeScheme in apps/cloud/src/pages/account.tsx.
pub(crate) fn valid_scheme(scheme: &str) -> bool {
    matches!(scheme, "codevisor" | "codevisor-dev")
        || scheme.strip_prefix("codevisor-dev-").is_some_and(|hash| {
            hash.len() == 10
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
}

pub(crate) enum Callback {
    Token(String),
    Failed,
}

impl Callback {
    pub(crate) fn parse(url: &Url, scheme: &str) -> Option<Self> {
        if url.scheme() != scheme
            || !valid_scheme(scheme)
            || !clean_authority(url)
            || !url.host_str()?.eq_ignore_ascii_case("cloud-auth")
            || url.port().is_some()
            || !matches!(url.path(), "" | "/")
        {
            return None;
        }
        if url.query_pairs().any(|(key, _)| key == "error") {
            return Some(Self::Failed);
        }
        let token = query_value(url, "ott")?;
        valid_token(&token).then_some(Self::Token(token))
    }
}

pub(crate) fn valid_token(text: &str) -> bool {
    !text.is_empty() && text.len() <= 8192 && text.bytes().all(|b| b.is_ascii_graphic())
}

fn query_value(url: &Url, field: &str) -> Option<String> {
    let mut fields = url.query_pairs().filter(|(key, _)| key == field);
    let value = fields.next()?.1.trim().to_owned();
    (fields.next().is_none() && !value.is_empty()).then_some(value)
}

#[derive(Clone)]
pub(crate) struct DeviceLink {
    pub(crate) origin: Origin,
    pub(crate) code: String,
}

impl DeviceLink {
    pub(crate) fn parse(url: &Url) -> Option<Self> {
        if !clean_authority(url) || !matches!(url.path(), "/device" | "/device/") {
            return None;
        }
        let origin = Origin::parse(&url.origin().ascii_serialization()).ok()?;
        Self::new(origin, query_value(url, "user_code")?)
    }

    pub(crate) fn from_input(value: &str, origin: &Origin) -> Option<Self> {
        let text = value.trim();
        if let Ok(url) = Url::parse(text) {
            return Self::parse(&url);
        }
        Self::new(origin.clone(), text.to_ascii_uppercase())
    }

    fn new(origin: Origin, code: String) -> Option<Self> {
        if !(1..=32).contains(&code.len())
            || !code.bytes().any(|b| b.is_ascii_alphanumeric())
            || !code.bytes().all(|b| b == b'-' || b.is_ascii_alphanumeric())
        {
            return None;
        }
        Some(Self { origin, code })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_untrusted_origins_and_discovery_downgrades() {
        for address in [
            "http://example.org",
            "http://localhost.example.org",
            "https://user@example.org",
            "https://example.org/?token=abc",
            "https://example.org/subpath",
            "https://example.org/#s",
            "file:///tmp/server",
        ] {
            assert!(Origin::parse(address).is_err())
        }
        let origin = Origin::parse("https://Cloud.Example:443/").unwrap();
        assert_eq!(origin.as_str(), "https://cloud.example");
        assert!(origin.endpoint("http://127.0.0.1:9000").is_err());
        assert!(origin.endpoint("https://api.example").is_ok());
        assert!(
            Origin::parse("http://[::1]:123")
                .unwrap()
                .endpoint("https://other.example")
                .is_err()
        );
    }
    #[test]
    fn handoff_uses_exact_worktree_and_only_puts_management_token_in_fragment() {
        let origin = Origin::parse("https://cloud.example").unwrap();
        let scheme = "codevisor-dev-aabbccddee";
        let login = origin.browser_url(scheme, Provider::GitHub, None).unwrap();
        assert_eq!(
            login.as_str(),
            "https://cloud.example/login/github?redirect=/auth/handoff%3Fapp%3Dcodevisor-dev-aabbccddee"
        );
        let link = origin
            .browser_url(scheme, Provider::Apple, Some("a+b=c"))
            .unwrap();
        assert_eq!(
            link.as_str(),
            "https://cloud.example/auth/connect/apple?app=codevisor-dev-aabbccddee#ott=a%2Bb%3Dc"
        );
        assert!(
            origin
                .browser_url("codevisor-dev-fake", Provider::GitHub, None)
                .is_err()
        );
    }
    #[test]
    fn callbacks_fail_closed_on_ambiguous_tokens_and_foreign_schemes() {
        let parse = |s: &str| Callback::parse(&Url::parse(s).unwrap(), "codevisor-dev");
        assert!(
            matches!(parse("codevisor-dev://cloud-auth?ott=a%2Bb%3Dc"),Some(Callback::Token(t)) if t=="a+b=c")
        );
        assert!(matches!(
            parse("codevisor-dev://cloud-auth?ott=abc&error=link_failed"),
            Some(Callback::Failed)
        ));
        for raw in [
            "codevisor://cloud-auth?ott=a",
            "codevisor-dev://cloud-auth?ott=a&ott=b",
            "codevisor-dev://cloud-auth?ott=%20",
            "codevisor-dev://cloud-auth.evil?ott=a",
            "codevisor-dev://cloud-auth?token=t",
            "codevisor-dev://user@cloud-auth?ott=x",
        ] {
            assert!(parse(raw).is_none())
        }
    }
    #[test]
    fn approval_links_retain_origin_and_reject_unusable_codes() {
        let origin = Origin::parse("https://example.org").unwrap();
        let link = DeviceLink::from_input(
            "https://EXAMPLE.org:8443/device/?user_code=%20ABCD-EFGH%20",
            &origin,
        )
        .unwrap();
        assert_ne!(link.origin.host(), origin.host());
        assert_eq!(link.origin.host(), "example.org:8443");
        assert_eq!(link.code, "ABCD-EFGH");
        for value in [
            "----",
            "code abc",
            "http://example.org/device?user_code=A",
            "https://example.org/device?user_code=A&user_code=B",
            "https://example.org/login?user_code=A",
            "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456789",
        ] {
            assert!(DeviceLink::from_input(value, &origin).is_none());
        }
    }
}
