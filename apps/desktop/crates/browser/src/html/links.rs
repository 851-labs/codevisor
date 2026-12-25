use percent_encoding::percent_decode_str;
use std::collections::HashMap;
use url::Url;
use uuid::Uuid;

const PREFIX: &str = "about:blank?cv-link=";
const MAX_LENGTH: usize = 8192;
const MAX_LINKS: usize = 2048;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) struct Link(Uuid);

impl Link {
    pub(crate) fn parse(url: &str) -> Option<Self> {
        let id = url.strip_prefix(PREFIX)?;
        let uuid = Uuid::try_parse(id).ok()?;
        (uuid.hyphenated().to_string() == id).then_some(Self(uuid))
    }
}

#[derive(Default)]
pub(super) struct Links(HashMap<Link, String>);

impl Links {
    pub fn get(&self, link: Link) -> Option<&str> {
        self.0.get(&link).map(String::as_str)
    }

    pub fn prepare(&mut self, href: &str, workspace: bool) -> Option<String> {
        if href.len() > MAX_LENGTH || href.chars().any(char::is_control) {
            return None;
        }
        let href = href.trim();
        if href.starts_with('#') {
            return Some(href.into());
        }
        if self.0.len() >= MAX_LINKS {
            return None;
        }
        let target = destination(href, workspace)?;
        let id = Uuid::new_v4();
        self.0.insert(Link(id), target);
        Some(format!("{PREFIX}{id}"))
    }
}

fn destination(href: &str, workspace: bool) -> Option<String> {
    let decoded = percent_decode_str(href).decode_utf8().ok()?;
    if decoded.chars().any(char::is_control) || decoded.contains('\\') {
        return None;
    }
    if let Ok(url) = Url::parse(href) {
        return match url.scheme() {
            "http" | "https"
                if url.has_host()
                    && href.split_once(':')?.1.starts_with("//")
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.host_str() != Some("attachments.codevisor.invalid") =>
            {
                Some(url.into())
            }
            "mailto" if !url.has_host() && url.path().contains('@') => Some(url.into()),
            _ => None,
        };
    }
    if !workspace {
        return None;
    }
    let (path, fragment) = href.split_once('#').unwrap_or((href, ""));
    let path = path.split('?').next()?;
    let local = percent_decode_str(path).decode_utf8().ok()?;
    if local.trim() != local
        || local.starts_with(['/', '~'])
        || local.contains(':')
        || local.split('/').any(|part| part.is_empty() || part == "..")
        || local.rsplit('/').next() == Some(".")
    {
        return None;
    }
    Some(if fragment.is_empty() {
        path.to_owned()
    } else {
        format!("{path}#{fragment}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_current_document_can_resolve_a_link() {
        let mut a = Links::default();
        let mut b = Links::default();
        let href = "https://example.org/?p=1&q=2";
        let token = a.prepare(href, false).unwrap();
        let link = Link::parse(&token).unwrap();
        assert_eq!(a.get(link), Some(href));
        assert_ne!(b.prepare(href, true).unwrap(), token);
        assert_eq!(b.get(link), None);
        assert_eq!(Link::parse(&format!("{token}#extra")), None);
        assert_eq!(Link::parse(&token.replace('?', "#")), None);
        assert_eq!(Link::parse("about:blank?cv-link=0"), None);
        assert_eq!(a.prepare(&token, true), None);
    }

    #[test]
    fn only_a_workspace_can_resolve_plain_relative_links() {
        for (href, expected) in [
            ("notes%20page.htm#L5", "notes%20page.htm#L5"),
            (
                "./assets/préview.html?v=1#part",
                "./assets/préview.html#part",
            ),
            ("./index.htm?ref=http://example.org/", "./index.htm"),
        ] {
            assert_eq!(destination(href, true).as_deref(), Some(expected));
            assert_eq!(destination(href, false), None);
        }
        for href in [
            "HTTP://Example.org",
            "https://example.org/guide",
            "mailto:help@example.org?subject=Help",
        ] {
            assert!(destination(href, false).is_some(), "{href}");
        }
    }

    #[test]
    fn dangerous_destinations_never_create_native_actions() {
        let mut links = Links::default();
        for href in [
            "",
            "?key",
            "//example.org",
            "file:///etc/passwd",
            "data:text/html,bad",
            "javaScript:alert(1)",
            "j%61vascript:alert(2)",
            "javascript%3aalert(3)",
            "about:blank",
            "x%00",
            r"\\host\folder",
            "%5c%5chost",
            "c:%5cfile",
            "/secrets",
            "%2Fsecrets",
            "foo/%2e%2e/other",
            "../file",
            "~/.ssh",
            ".",
            "https://name:pw@example.org/",
            "https://attachments.codevisor.invalid/other",
            "mailto:user@example.org?subject=B%0D%0ACc:foo",
            "https://example.org/\nfile",
            &"x".repeat(MAX_LENGTH + 1),
        ] {
            assert!(links.prepare(href, true).is_none(), "{href}");
        }
        assert!(links.0.is_empty());
    }
}
