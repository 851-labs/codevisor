use anyhow::{Result, ensure};
use url::{Host, Url};

pub struct Endpoint {
    origin: String,
    pub loopback: bool,
}

impl Endpoint {
    pub fn new(input: &str) -> Result<Self> {
        let url = Url::parse(input.trim())?;
        ensure!(
            matches!(url.scheme(), "http" | "https") && url.has_host(),
            "Enter a server address starting with http:// or https://"
        );
        ensure!(
            url.username().is_empty()
                && url.password().is_none()
                && url.fragment().is_none()
                && url.query().is_none()
                && url.path() == "/",
            "Enter the server origin only. Use the separate token field for credentials."
        );
        Ok(Self {
            origin: url.origin().ascii_serialization(),
            loopback: match url.host() {
                Some(Host::Domain("localhost")) => true,
                Some(Host::Ipv4(ip)) => ip.is_loopback(),
                Some(Host::Ipv6(ip)) => ip.is_loopback(),
                _ => false,
            },
        })
    }

    pub fn origin(&self) -> &str {
        &self.origin
    }

    pub fn url(&self, path: &str) -> Result<Url> {
        ensure!(path.starts_with("/v1/"), "Expected a Codevisor API path");
        let url = Url::parse(&format!("{}{path}", self.origin))?;
        ensure!(
            url.path().starts_with("/v1/") && url.fragment().is_none(),
            "Invalid API path"
        );
        Ok(url)
    }

    pub fn websocket(&self, path: &str) -> Result<Url> {
        let mut url = self.url(path)?;
        let scheme = if url.scheme() == "https" { "wss" } else { "ws" };
        url.set_scheme(scheme)
            .map_err(|_| anyhow::anyhow!("Invalid socket protocol"))?;
        Ok(url)
    }
}

pub fn segment(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn socket_uses_the_server_origin_and_preserves_query_and_ipv6() {
        let server = Endpoint::new(" https://[::1]:9876/ ").unwrap();
        let url = server.websocket("/v1/events/socket?since=381").unwrap();
        assert_eq!(url.as_str(), "wss://[::1]:9876/v1/events/socket?since=381");
        assert_eq!(segment("foo +/%?Ω#"), "foo%20%2B%2F%25%3F%CE%A9%23");
    }

    #[test]
    fn authenticated_paths_cannot_change_the_origin_or_leave_api() {
        let server = Endpoint::new("http://localhost:4000").unwrap();
        for path in [
            "//example.com/v1/",
            "https://example.com/v1/",
            "/v1/../foo",
            "/v1/%2e%2e/secret",
            "/v1/x#fragment",
        ] {
            assert!(server.url(path).is_err(), "{path}");
        }
        for base in [
            "ftp://localhost",
            "https://example.org/?token=bad",
            "http://a:p@localhost",
            "https://server/some/path",
        ] {
            assert!(Endpoint::new(base).is_err(), "{base}");
        }
    }
}
