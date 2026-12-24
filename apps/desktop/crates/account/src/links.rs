use crate::api::Provider;
use crate::error::{Problem, Result};
use url::{Host, Url, form_urlencoded};

const MAX_TOKEN_BYTES: usize = 8192;

#[derive(Clone, Eq, PartialEq)]
pub(crate) struct Origin(Url);

impl Origin {
    pub(crate) fn parse(input: &str) -> Result<Self> {
        let input = input.trim_matches(' ');
        let (scheme, authority) = input.split_once("://").ok_or(Problem::Origin)?;
        let authority = authority.strip_suffix('/').unwrap_or(authority);
        if authority.is_empty()
            || authority.ends_with(':')
            || authority.contains(['/', '\\', '@', '?', '#'])
            || input.chars().any(|c| c.is_control() || c.is_whitespace())
        {
            return Err(Problem::Origin);
        }
        let url = Url::parse(input).map_err(|_| Problem::Origin)?;
        if !scheme.eq_ignore_ascii_case(url.scheme())
            || url.port() == Some(0)
            || !allowed_host(&url)
        {
            return Err(Problem::Origin);
        }
        Ok(Self(url))
    }

    pub(crate) fn is_local(&self) -> bool {
        match self.0.host() {
            Some(Host::Domain(name)) => {
                let name = name.trim_end_matches('.');
                name == "localhost" || name.ends_with(".localhost")
            }
            Some(Host::Ipv4(ip)) => ip.is_loopback(),
            Some(Host::Ipv6(ip)) => ip.to_canonical().is_loopback(),
            None => false,
        }
    }

    pub(crate) fn is_persistent(&self) -> bool {
        self.0.scheme() == "https" && !self.is_local()
    }

    pub(crate) fn endpoint(&self, input: &str) -> Result<Self> {
        let endpoint = Self::parse(input)?;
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

    pub(crate) fn login_url(&self, provider: Provider, user_code: &str) -> Result<Url> {
        if !valid_user_code(user_code) {
            return Err(Problem::Response);
        }
        let mut url = self.url(&format!("/login/{}", social(provider)?));
        let redirect = format!("/device?user_code={user_code}");
        url.query_pairs_mut().append_pair("redirect", &redirect);
        Ok(url)
    }

    pub(crate) fn link_url(&self, scheme: &str, provider: Provider, token: &str) -> Result<Url> {
        if !valid_scheme(scheme) {
            return Err(Problem::Link);
        }
        let mut url = self.url(&format!("/auth/connect/{}", social(provider)?));
        url.query_pairs_mut().append_pair("app", scheme);
        let fragment = form_urlencoded::Serializer::new(String::new())
            .append_pair("ott", token)
            .finish();
        url.set_fragment(Some(&fragment));
        Ok(url)
    }
}

fn social(provider: Provider) -> Result<&'static str> {
    match provider {
        Provider::GitHub => Ok("github"),
        Provider::Apple => Ok("apple"),
        _ => Err(Problem::SignIn),
    }
}

fn allowed_host(url: &Url) -> bool {
    match (url.scheme(), url.host()) {
        ("https", Some(Host::Domain(name))) => {
            let name = name.strip_suffix('.').unwrap_or(name);
            name.split('.').all(|label| {
                !label.is_empty()
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            })
        }
        ("https", Some(Host::Ipv4(ip))) => !ip.is_unspecified(),
        ("https", Some(Host::Ipv6(ip))) => !ip.to_canonical().is_unspecified(),
        ("http", _) => matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        _ => false,
    }
}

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
    pub(crate) fn parse(raw: &str, scheme: &str) -> Option<Self> {
        let destination = raw.strip_prefix(scheme)?.strip_prefix("://")?;
        let (host, query) = destination.split_once('?')?;
        if !valid_scheme(scheme) || !matches!(host, "cloud-auth" | "cloud-auth/") {
            return None;
        }
        if matches!(
            query,
            "error=sign_in_failed" | "error=session_expired" | "error=link_failed"
        ) {
            return Some(Self::Failed);
        }
        let token = query_value(query, "ott")?;
        valid_token(&token).then_some(Self::Token(token))
    }
}

pub(crate) fn valid_token(text: &str) -> bool {
    !text.is_empty() && text.len() <= MAX_TOKEN_BYTES && text.bytes().all(|b| b.is_ascii_graphic())
}

fn query_value(query: &str, field: &str) -> Option<String> {
    let (name, encoded) = query.split_once('=')?;
    if name != field || encoded.len() > 3 * MAX_TOKEN_BYTES || !valid_encoding(encoded) {
        return None;
    }
    let (_, value) = form_urlencoded::parse(query.as_bytes()).next()?;
    Some(value.into_owned())
}

fn valid_encoding(encoded: &str) -> bool {
    let mut bytes = encoded.bytes();
    while let Some(b) = bytes.next() {
        if b == b'%' {
            if !bytes.next().is_some_and(|d| d.is_ascii_hexdigit())
                || !bytes.next().is_some_and(|d| d.is_ascii_hexdigit())
            {
                return false;
            }
        } else if !b.is_ascii_alphanumeric() && !b"-_.!~*'()".contains(&b) {
            return false;
        }
    }
    true
}

fn valid_user_code(code: &str) -> bool {
    (1..=32).contains(&code.len())
        && code.bytes().any(|b| b.is_ascii_alphanumeric())
        && code.bytes().all(|b| b == b'-' || b.is_ascii_alphanumeric())
}

#[derive(Clone)]
pub(crate) struct DeviceLink {
    pub(crate) origin: Origin,
    pub(crate) code: String,
}

impl DeviceLink {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        let (path, query) = raw.split_once('?')?;
        let origin = path
            .strip_suffix('/')
            .unwrap_or(path)
            .strip_suffix("/device")?;
        if origin.ends_with('/') || origin.trim() != origin {
            return None;
        }
        let origin = Origin::parse(origin).ok()?;
        let code = query_value(query, "user_code")?;
        Self::new(origin, code.trim().to_owned())
    }

    pub(crate) fn from_input(value: &str, origin: &Origin) -> Option<Self> {
        if value.contains("://") {
            return Self::parse(value.trim_matches(' '));
        }
        Self::new(origin.clone(), value.trim().to_ascii_uppercase())
    }

    fn new(origin: Origin, code: String) -> Option<Self> {
        valid_user_code(&code).then_some(Self { origin, code })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{canonical_origin, persistent_origin};

    #[test]
    fn rejects_untrusted_origins_and_discovery_downgrades() {
        for address in [
            "http://example.org",
            "http://localhost.example.org",
            "http://127.0.0.2",
            "http://[::1]:0",
            "https://example.org:0",
            "https://example.org:00000/",
            "https://example.org:",
            "https://example.org:65536",
            "https:example.org",
            "https:///example.org",
            "https://.",
            "https://*.example.org",
            "https://%2A.example.org",
            "https://cloud..example.org",
            "https://@example.org",
            "https://user@example.org",
            "https://example.org/?token=abc",
            "https://example.org/subpath",
            "https://example.org/path/..",
            "https://example.org/%2e",
            "https://example.org\\",
            "https://exa\nmple.org",
            "\thttps://example.org",
            "https://example.org/#s",
            "file:///tmp/server",
        ] {
            assert!(canonical_origin(address).is_none(), "{address:?}");
            assert!(!persistent_origin(address), "{address:?}");
        }
        let origin = Origin::parse("https://Cloud.Example:443/").unwrap();
        assert_eq!(origin.as_str(), "https://cloud.example");
        assert!(origin.endpoint("http://127.0.0.1:9000").is_err());
        assert!(origin.endpoint("https://api.example:0").is_err());
        assert!(origin.endpoint("https://localhost.").is_err());
        assert!(origin.endpoint("https://api.example").is_ok());
        assert!(
            Origin::parse("http://[::1]:123")
                .unwrap()
                .endpoint("https://other.example")
                .is_err()
        );
    }

    #[test]
    fn only_nonlocal_https_origins_can_restore_a_session_or_device() {
        for address in [
            "http://localhost:8080",
            "http://127.0.0.1",
            "http://[::1]",
            "https://localhost.",
            "https://test.localhost",
            "https://127.0.0.2",
            "https://[::ffff:127.0.0.1]",
        ] {
            assert!(canonical_origin(address).is_some());
            assert!(!persistent_origin(address));
        }
        for (address, expected) in [
            (" HTTPS://EXAMPLE.org:443/ ", "https://example.org"),
            ("https://bücher.test", "https://xn--bcher-kva.test"),
            ("https://[2001:db8::1]:8443/", "https://[2001:db8::1]:8443"),
        ] {
            assert_eq!(canonical_origin(address).as_deref(), Some(expected));
            assert!(persistent_origin(address));
        }
    }

    #[test]
    fn linking_uses_exact_worktree_and_only_puts_management_token_in_fragment() {
        let origin = Origin::parse("https://cloud.example").unwrap();
        let scheme = "codevisor-dev-aabbccddee";
        let link = origin.link_url(scheme, Provider::Apple, "a+b=c").unwrap();
        assert_eq!(
            link.as_str(),
            "https://cloud.example/auth/connect/apple?app=codevisor-dev-aabbccddee#ott=a%2Bb%3Dc"
        );
        assert!(
            origin
                .link_url("codevisor-dev-fake", Provider::GitHub, "fixture")
                .is_err()
        );
    }

    #[test]
    fn callbacks_fail_closed_on_ambiguous_tokens_and_foreign_schemes() {
        let parse = |s: &str| Callback::parse(s, "codevisor-dev");
        assert!(matches!(
            parse("codevisor-dev://cloud-auth?ott=a%2Bb%3Dc"),
            Some(Callback::Token(t)) if t == "a+b=c"
        ));
        let full = format!("codevisor-dev://cloud-auth?ott={}", "%41".repeat(8192));
        assert!(matches!(parse(&full), Some(Callback::Token(t)) if t.len() == 8192));
        assert!(parse(&(full + "a")).is_none());
        for error in ["link_failed", "sign_in_failed", "session_expired"] {
            let url = format!("codevisor-dev://cloud-auth/?error={error}");
            assert!(matches!(parse(&url), Some(Callback::Failed)));
        }
        for raw in [
            "codevisor://cloud-auth?ott=a",
            "codevisor-dev-0123456789://cloud-auth?ott=a",
            "codevisor-dev://cloud-auth?ott=a&ott=b",
            "codevisor-dev://cloud-auth?ott=abc&error=link_failed",
            "codevisor-dev://cloud-auth?error=unknown",
            "codevisor-dev://cloud-auth?error=link_failed&error=session_expired",
            "codevisor-dev://cloud-auth?ott=a&",
            "codevisor-dev://cloud-auth?ott=a#fragment",
            "codevisor-dev://cloud-auth?ott=a%zz",
            "codevisor-dev://cloud-auth?ott=a%0",
            "codevisor-dev://cloud-auth?ott=a%20",
            "codevisor-dev://cloud-auth?ott=+a",
            "codevisor-dev://cloud-auth?ott=%20",
            "codevisor-dev://cloud-auth?ott=a\n",
            "codevisor-dev://cloud-auth:443?ott=a",
            "codevisor-dev://cloud-auth/../?ott=a",
            "codevisor-dev://@cloud-auth?ott=x",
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
            "https://example.org:0/device?user_code=A",
            "\thttps://example.org/device?user_code=A",
            "https://@example.org/device?user_code=A",
            "https://example.org/path/../device?user_code=A",
            "https://example.org//device?user_code=A",
            "https://example.org/device?user_code=A#ignored",
            "https://example.org/device?user_code=A&ott=B",
            "https://example.org/device?user_code=A&user_code=B",
            "https://example.org/login?user_code=A",
            "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456789",
        ] {
            assert!(DeviceLink::from_input(value, &origin).is_none());
        }
    }
}
