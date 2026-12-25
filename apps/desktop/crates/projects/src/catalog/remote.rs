use serde::{Deserialize, Deserializer};
use url::Url;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Remote {
    Unsupported,
    Usable { key: String, url: String },
}

pub(super) fn deserialize<'de, D: Deserializer<'de>>(
    decoder: D,
) -> Result<Option<Remote>, D::Error> {
    let url = Option::<String>::deserialize(decoder)?;
    Ok(url.map(|url| {
        let url = url.trim();
        repository(url).map_or(Remote::Unsupported, |key| Remote::Usable {
            key,
            url: url.to_owned(),
        })
    }))
}

pub(super) fn sign_in_key(raw: &str) -> Option<String> {
    let remote = raw.trim();
    if remote.contains('\\')
        || remote.contains(char::is_control)
        || remote.contains(char::is_whitespace)
    {
        return None;
    }
    if let Some((scheme, rest)) = remote.split_once("://") {
        let (authority, _) = rest.split_once('/')?;
        if !matches!(scheme, "https" | "http" | "ssh" | "git")
            || authority.is_empty()
            || authority.matches('@').count() > 1
        {
            return None;
        }
        let url = Url::parse(remote).ok()?;
        return repository(&format!("https://{}{}", url.host_str()?, url.path()));
    }

    let (authority, path) = remote.split_once(':')?;
    if authority.contains('/') || path.starts_with('/') {
        return None;
    }
    let host = authority
        .split_once('@')
        .map_or(authority, |(_, host)| host);
    repository(&format!("git@{host}:{path}"))
}

pub(crate) fn repository(remote: &str) -> Option<String> {
    if remote.contains(['?', '#', '\\'])
        || remote.contains(char::is_control)
        || remote.contains(char::is_whitespace)
    {
        return None;
    }
    let (host, path) = if let Some(location) = remote.strip_prefix("git@") {
        let (host, path) = location.split_once(':')?;
        if path.starts_with("//")
            || !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        {
            return None;
        }
        (host.to_owned(), path.to_owned())
    } else {
        let (scheme, rest) = remote.split_once("://")?;
        let url = Url::parse(remote).ok()?;
        let authority = rest.split_once('/')?.0;
        if authority.is_empty()
            || !matches!(scheme, "https" | "http" | "git" | "ssh")
            || url.password().is_some()
            || (authority.contains('@')
                && !(scheme == "ssh" && authority.starts_with("git@") && url.username() == "git"))
        {
            return None;
        }
        let host = url.host_str()?.trim_matches(['[', ']']);
        (host.to_owned(), decode_path(url.path())?)
    };
    let path = path
        .trim_matches('/')
        .trim_start_matches('~')
        .trim_start_matches('/')
        .to_lowercase();
    let path = path.strip_suffix(".git").unwrap_or(&path);
    if host.is_empty()
        || host.starts_with('-')
        || path.contains(char::is_control)
        || path.contains('\\')
        || path.split('/').any(|part| matches!(part, "" | "." | ".."))
    {
        return None;
    }
    Some(format!("{}/{path}", host.to_lowercase()))
}

fn decode_path(path: &str) -> Option<String> {
    let mut decoded = Vec::with_capacity(path.len());
    let mut bytes = path.bytes();
    while let Some(byte) = bytes.next() {
        decoded.push(if byte == b'%' {
            let high = char::from(bytes.next()?).to_digit(16)?;
            let low = char::from(bytes.next()?).to_digit(16)?;
            (high * 16 + low) as u8
        } else {
            byte
        });
    }
    String::from_utf8(decoded).ok()
}
