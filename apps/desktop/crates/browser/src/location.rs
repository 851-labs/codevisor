use crate::privacy;
use url::{Host, Url, form_urlencoded};

pub const HOME: &str = "https://www.google.com/";

pub fn navigation(input: &str) -> Option<Url> {
    let text = input.trim();
    if text.is_empty()
        || text.contains('\\')
        || text.contains(char::is_control)
        || text.contains(char::is_whitespace)
    {
        return None;
    }
    let mut url = if text.contains("://") {
        Url::parse(text).ok()?
    } else {
        let host = text.split(['/', '?', '#']).next()?.to_ascii_lowercase();
        let local = host == "localhost"
            || host.ends_with(".localhost")
            || host.starts_with("127.")
            || host.contains(':');
        let scheme = if local { "http" } else { "https" };
        Url::parse(&format!("{scheme}://{text}")).ok()?
    };
    if !is_web(&url) || plugin_path(text, &url) {
        return None;
    }
    canonicalize(&mut url)?;
    Some(url)
}

pub fn plugin_path(input: &str, url: &Url) -> bool {
    privacy::contains_plugin_path(input)
        || input != url.as_str() && privacy::contains_plugin_path(url.as_str())
}

pub fn document(input: &str) -> Option<Url> {
    let (scheme, _) = input.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("https") && !scheme.eq_ignore_ascii_case("http") {
        return None;
    }
    navigation(input)
}

pub fn is_web(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.port() != Some(0)
        && url.username().is_empty()
        && url.password().is_none()
}

pub fn address_bar(input: &str) -> Option<Url> {
    let text = input.trim();
    if text.is_empty() {
        return None;
    }
    let authority = text.split(['/', '?', '#']).next()?;
    let address = authority.eq_ignore_ascii_case("localhost")
        || authority.contains(['.', ':', '['])
        || text.contains('/');
    if text.contains("://") || (address && !text.chars().any(char::is_whitespace)) {
        return navigation(text);
    }
    if privacy::sensitive(text) {
        return None;
    }
    let query = desktop_core::segment(text);
    Url::parse(&format!("{HOME}search?q={query}")).ok()
}

pub fn display(url: &Url) -> String {
    let Some(host) = url.host_str() else {
        return url.to_string();
    };
    let host = host.strip_prefix("www.").unwrap_or(host);
    match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    }
}

fn canonicalize(url: &mut Url) -> Option<()> {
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

pub fn proxied(url: &Url) -> Url {
    let alias = match url.host() {
        Some(Host::Domain("localhost" | "localhost.")) => "proxy.localhost".to_owned(),
        Some(Host::Ipv4(ip)) if ip.is_unspecified() => "proxy.localhost".to_owned(),
        Some(Host::Ipv4(ip)) if ip.is_loopback() => {
            format!("ipv4-{}.proxy.localhost", ip.to_string().replace('.', "-"))
        }
        Some(Host::Ipv6(ip)) if ip.is_loopback() => "ipv6.proxy.localhost".to_owned(),
        _ => return url.clone(),
    };
    let mut target = url.clone();
    target.set_host(Some(&alias)).expect("valid proxy alias");
    target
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

pub fn editable(url: &Url) -> String {
    if url.as_str() == "about:blank" {
        return String::new();
    }
    if shareable(url) {
        url.to_string()
    } else {
        url.origin().ascii_serialization()
    }
}

pub fn session(text: &str) -> Option<String> {
    let (scheme, target) = text.split_once("://")?;
    let (host, id) = target.split_once('/')?;
    if !codevisor_scheme(scheme) || !host.eq_ignore_ascii_case("session") {
        return None;
    }
    uuid::Uuid::parse_str(id).ok().map(|id| id.to_string())
}

pub fn sign_in_return(text: &str) -> bool {
    text.split_once("://").is_some_and(|(scheme, target)| {
        codevisor_scheme(scheme)
            && target
                .strip_suffix('/')
                .unwrap_or(target)
                .eq_ignore_ascii_case("signed-in")
    })
}

fn codevisor_scheme(scheme: &str) -> bool {
    let scheme = scheme.to_ascii_lowercase();
    matches!(scheme.as_str(), "codevisor" | "codevisor-dev")
        || scheme
            .strip_prefix("codevisor-dev-")
            .is_some_and(|hash| hash.len() == 10 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn address_bar_distinguishes_local_servers_domains_and_search_terms() {
        for (input, expected, label) in [
            (
                " localhost:3030/abc?q=hi ",
                "http://localhost:3030/abc?q=hi",
                "localhost:3030",
            ),
            ("[::1]:4321/foo", "http://[::1]:4321/foo", "[::1]:4321"),
            ("127.0.0.5", "http://127.0.0.5/", "127.0.0.5"),
            (
                "www.exAmple.com/news",
                "https://www.example.com/news",
                "example.com",
            ),
            ("devbox:8765", "http://devbox:8765/", "devbox:8765"),
            (
                "https://www.example.com:443/a",
                "https://www.example.com/a",
                "example.com",
            ),
            ("cats", "https://www.google.com/search?q=cats", "google.com"),
            (
                "c++ & 你好",
                "https://www.google.com/search?q=c%2B%2B%20%26%20%E4%BD%A0%E5%A5%BD",
                "google.com",
            ),
        ] {
            let url = address_bar(input).unwrap();
            assert_eq!(url.as_str(), expected, "{input}");
            assert_eq!(display(&url), label);
        }
        for input in [
            "",
            "file:///tmp/a",
            "ftp://example.org/",
            "https://name:password@host",
            "https://a:0",
            "localhost:99999",
            "javascript:alert(1)",
            "https://a b",
        ] {
            assert!(address_bar(input).is_none(), "{input}");
        }
    }

    #[test]
    fn machine_loopback_routing_preserves_path_query_and_fragment() {
        for (visible, alias) in [
            ("localhost", "proxy.localhost"),
            ("127.0.0.23", "ipv4-127-0-0-23.proxy.localhost"),
            ("[::1]", "ipv6.proxy.localhost"),
            ("web.example", "web.example"),
        ] {
            let visible = format!("http://{visible}:7000/a?b=1#hello");
            let wire = format!("http://{alias}:7000/a?b=1#hello");
            assert_eq!(proxied(&Url::parse(&visible).unwrap()).as_str(), wire);
            assert_eq!(navigation(&wire).unwrap().as_str(), visible);
        }
        assert!(navigation("http://ipv4-127-0-0-999.proxy.localhost/").is_none());
        assert_eq!(
            navigation("http://codevisor.localhost").unwrap().as_str(),
            "http://localhost/"
        );
    }

    #[test]
    fn callback_secrets_and_scoped_links_cannot_leave_the_browser() {
        for path in [
            "?CoDe=123",
            "?%73tate=123",
            "#access_token=abc",
            "#/finish?id_token=abc",
            "?SAMLResponse=123",
            "/v1/plugins/panes/secret/",
            "/v1/plugins/apps/v?token=secret",
            "?continue=%2Fv1%2Fplugins%2Fpanes%2Fsecret%2F",
            "?ott=secret",
            "?api_key=secret",
            "?accessToken=secret",
            "?redirect=https%3A%2F%2Fuser%3Apass%40example.org",
            "#abcdefghijklmno_0123456789_abcdefghijklmno-x",
            "?X-Amz-Signature=secret",
            "?next=https%3A%2F%2Fexample.org%2F%3Ftoken%3Dsecret",
            "#%2Fcallback%3Fcode%3Dsecret",
            "?next=%252Fv1%252Fplugins%252Fpanes%252Fsecret",
            "?redirect=http%3A%2F%2Fproxy.localhost%3A3000",
        ] {
            let url = Url::parse(&format!("https://host/{path}")).unwrap();
            assert!(!shareable(&url), "{path}");
            assert_eq!(editable(&url), "https://host");
        }
        assert!(shareable(
            &navigation("http://localhost:3000/?q=code#search").unwrap()
        ));
    }
}
