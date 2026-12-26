pub mod privacy;

use url::{Url, form_urlencoded};

pub fn is_web(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.port() != Some(0)
        && url.username().is_empty()
        && url.password().is_none()
}

pub fn canonicalize(url: &mut Url) -> Option<()> {
    let host = url.host_str()?.trim_end_matches('.');
    let base = host
        .strip_suffix(".proxy.localhost")
        .or_else(|| host.strip_suffix(".codevisor.localhost"));
    match base {
        _ if matches!(host, "proxy.localhost" | "codevisor.localhost") => {
            url.set_host(Some("localhost")).ok()?
        }
        Some("ipv6") => url.set_host(Some("[::1]")).ok()?,
        Some(alias) if alias.starts_with("ipv4-127-") => {
            let ip: std::net::Ipv4Addr = alias[5..].replace('-', ".").parse().ok()?;
            url.set_ip_host(ip.into()).ok()?;
        }
        Some(_) => return None,
        _ => {}
    }
    Some(())
}

fn private_query(query: &str) -> bool {
    form_urlencoded::parse(query.as_bytes())
        .any(|(key, _)| privacy::private_key(&key.to_ascii_lowercase()))
}

pub fn shareable(url: &Url) -> bool {
    if !is_web(url) || url.query().is_some_and(private_query) {
        return false;
    }
    if let Some(fragment) = url.fragment()
        && (private_query(fragment)
            || fragment
                .split_once('?')
                .is_some_and(|(_, query)| private_query(query)))
    {
        return false;
    }
    !privacy::sensitive(url.as_str())
}

pub fn dropped_url(value: &str) -> Option<String> {
    if value.trim() != value || value.contains(char::is_control) {
        return None;
    }
    let mut parsed = Url::parse(value).ok()?;
    if parsed.scheme() == "file" || privacy::contains_plugin_path(value) {
        return None;
    }
    if matches!(parsed.scheme(), "http" | "https") {
        let before = parsed.host_str()?.to_owned();
        canonicalize(&mut parsed)?;
        if !shareable(&parsed) {
            return None;
        }
        if parsed.host_str()? != before {
            return Some(parsed.into());
        }
    }
    (!privacy::sensitive(value)).then(|| value.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_proxy_aliases_are_translated_only_in_the_authority() {
        for (before, after) in [
            ("proxy.localhost", "localhost"),
            ("codevisor.localhost", "localhost"),
            ("ipv4-127-4-3-2.proxy.localhost", "127.4.3.2"),
            ("ipv6.proxy.localhost", "[::1]"),
        ] {
            let raw = format!("http://{before}:3100/%E8%A1%8C?one=two#end");
            let actual = format!("http://{after}:3100/%E8%A1%8C?one=two#end");
            assert_eq!(dropped_url(&raw).as_deref(), Some(actual.as_str()));
        }
        assert!(dropped_url("https://example.org/?next=http%3A%2F%2Fproxy.localhost").is_none());
    }

    #[test]
    fn sensitive_raw_text_cannot_be_hidden_by_normalizing_the_path() {
        for address in [
            "https://example.org/secret=hidden/../public",
            "http://proxy.localhost/?token=x",
            "https://example.org/v1/plugins/apps/../docs",
            "https://example.org/#/signin?access_token=private",
        ] {
            assert!(dropped_url(address).is_none());
        }
    }
}
