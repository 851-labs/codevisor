use percent_encoding::percent_decode_str;
use url::Url;

pub(crate) const ATTACHMENTS: &str = "https://attachments.codevisor.invalid/";

pub(crate) enum Link {
    File { path: String, line: Option<u32> },
    External(String),
    Attachment(String),
}

pub(crate) fn attachment_id(target: &str) -> Option<String> {
    let raw = target.strip_prefix(ATTACHMENTS)?.split(['?', '#']).next()?;
    let id = percent_decode_str(raw).decode_utf8().ok()?;
    valid_id(&id).then(|| id.into_owned())
}

pub(crate) fn attachment_name(target: &str) -> Option<String> {
    let query = target
        .strip_prefix(ATTACHMENTS)?
        .split('#')
        .next()?
        .split_once('?')?
        .1;
    let raw = query
        .split('&')
        .find_map(|field| field.strip_prefix("name="))?;
    let decoded = percent_decode_str(raw).decode_utf8().ok()?;
    leaf(&decoded).map(str::to_owned)
}

pub(crate) fn leaf(name: &str) -> Option<&str> {
    name.rsplit(['/', '\\'])
        .next()
        .filter(|part| valid_id(part))
}

pub(crate) fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..") && !id.contains(['/', '\\']) && !id.chars().any(char::is_control)
}

pub(crate) fn link(target: &str) -> Option<Link> {
    let target = target.trim();
    if target.starts_with("data:") {
        return None;
    }
    if target.starts_with(ATTACHMENTS) {
        return attachment_id(target).map(Link::Attachment);
    }
    if target.is_empty() || target.starts_with(['#', '?']) || target.chars().any(char::is_control) {
        return None;
    }
    let raw = target.split('#').next()?;
    let line = fragment_line(target);
    if let Some(output) = raw.strip_prefix("sandbox:/mnt/data/") {
        let file = percent_decode_str(output).decode_utf8().ok()?;
        if file.contains('\\')
            || file
                .split('/')
                .any(|part| part.is_empty() || part.starts_with('.'))
        {
            return None;
        }
        return file_link(raw.strip_prefix("sandbox:")?, line);
    }
    if !drive_path(target)
        && let Ok(url) = Url::parse(target)
    {
        return match url.scheme() {
            "https" | "http" | "mailto" => Some(Link::External(url.into())),
            "file" if url.host().is_none() && target.starts_with("file:///") => {
                let path = raw.strip_prefix("file://")?.split('?').next()?;
                let drive = path.strip_prefix('/').filter(|s| drive_path(s));
                file_link(drive.unwrap_or(path), line)
            }
            scheme if scheme.contains('.') && numbered(raw).1.is_some() => file_link(raw, line),
            _ => None,
        };
    }
    file_link(raw, line)
}

pub(crate) fn fragment_line(target: &str) -> Option<u32> {
    let range = target.split_once('#')?.1.strip_prefix('L')?;
    let (start, end) = range.split_once('-').unwrap_or((range, range));
    number(end.strip_prefix('L').unwrap_or(end))?;
    number(start)
}

fn number(raw: &str) -> Option<u32> {
    raw.bytes()
        .all(|b| b.is_ascii_digit())
        .then(|| raw.parse().ok())
        .flatten()
}

fn numbered(raw: &str) -> (&str, Option<u32>) {
    let Some((path, last)) = raw.rsplit_once(':') else {
        return (raw, None);
    };
    let Some(last) = number(last) else {
        return (raw, None);
    };
    if let Some((path, first)) = path.rsplit_once(':')
        && let Some(line) = number(first)
    {
        return (path, Some(line));
    }
    (path, Some(last))
}

fn file_link(raw: &str, anchor: Option<u32>) -> Option<Link> {
    let (raw, line) = numbered(raw);
    let path = percent_decode_str(raw).decode_utf8().ok()?;
    let network_path = matches!(path.as_bytes(), [b'/' | b'\\', b'/' | b'\\', ..]);
    if path.is_empty() || network_path || path.chars().any(char::is_control) {
        return None;
    }
    if !drive_path(&path) && Url::parse(&path).is_ok() {
        return None;
    }
    Some(Link::File {
        path: path.into_owned(),
        line: anchor.or(line),
    })
}

fn drive_path(path: &str) -> bool {
    matches!(path.as_bytes(), [letter, b':', b'/' | b'\\', ..] if letter.is_ascii_alphabetic())
}

pub(crate) fn in_document(document: &str, path: &str) -> Option<String> {
    let windows = drive_path(document) || drive_path(path);
    let parent = document
        .rfind(['/', '\\'])
        .map_or("", |end| &document[..=end]);
    let path = match path {
        _ if drive_path(path) || path.starts_with("~/") => path.to_owned(),
        _ if path.starts_with(['/', '\\']) && drive_path(document) => {
            format!("{}{path}", &document[..2])
        }
        _ if path.starts_with('/') => path.to_owned(),
        _ => format!("{parent}{path}"),
    };
    let path = path.replace('\\', "/");
    let root = if drive_path(&path) {
        &path[..3]
    } else if path.starts_with("~/") {
        "~/"
    } else if path.starts_with('/') {
        "/"
    } else {
        ""
    };
    let mut parts = Vec::new();
    for part in path[root.len()..].split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|last| *last != "..") => {
                parts.pop();
            }
            ".." if !root.is_empty() => {}
            _ if windows && part.contains(':') => return None,
            _ => parts.push(part),
        }
    }
    let mut result = format!("{root}{}", parts.join("/"));
    if result.is_empty() {
        result.push('.');
    }
    if path.ends_with('/') && !result.ends_with('/') {
        result.push('/');
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sandbox_outputs_open_as_files_on_the_session_machine() {
        assert!(
            matches!(link("sandbox:/mnt/data/Pip%20Turn.mp4"), Some(Link::File { path, line: None }) if path == "/mnt/data/Pip Turn.mp4")
        );
        for target in [
            "sandbox:/etc/other",
            "sandbox://host/mnt/data/file",
            "sandbox:/mnt/data/%2e%2e%2fsecret",
            "sandbox:/mnt/data/%2ehidden",
            "sandbox:/mnt/data/%5cother",
        ] {
            assert!(link(target).is_none());
        }
    }

    #[test]
    fn attachment_links_preserve_literal_plus_and_decode_only_the_file_name() {
        let target =
            "https://attachments.codevisor.invalid/x?name=docs%2FC++%20%26%20Rust.pdf#page";
        assert_eq!(attachment_name(target).as_deref(), Some("C++ & Rust.pdf"));
        for name in ["..", "%00", "folder%2F", "unsafe%0Aname"] {
            assert!(attachment_name(&format!("{ATTACHMENTS}x?name={name}")).is_none());
        }
    }

    #[test]
    fn document_links_resolve_from_the_source_folder_on_the_session_machine() {
        for (document, link, expected) in [
            ("/repo/docs/readme.md", "../src/lib.rs", "/repo/src/lib.rs"),
            ("docs/readme.md", "../../elsewhere.md", "../elsewhere.md"),
            ("/repo/docs/readme.md", "guide/", "/repo/docs/guide/"),
            ("/repo/docs/readme.md", "~/notes.md", "~/notes.md"),
            (r"C:\repo\docs\index.html", "../img.png", "C:/repo/img.png"),
            (r"C:\repo\docs\index.html", "/root.md", "C:/root.md"),
            (r"C:\repo\docs\index.html", r"D:\other.md", "D:/other.md"),
        ] {
            assert_eq!(in_document(document, link).as_deref(), Some(expected));
        }
        assert!(in_document("C:/repo/doc.md", "dir/file:stream").is_none());
    }

    #[test]
    fn line_anchors_are_navigation_metadata_not_part_of_a_download_path() {
        for (target, expected, row) in [
            ("lib.rs:34:2", "lib.rs", 34),
            ("./a.md#L5-L10", "./a.md", 5),
            ("file:///tmp/a%20b.html#L7-8", "/tmp/a b.html", 7),
            (r"C:\dir\file.py:21", r"C:\dir\file.py", 21),
            ("readme.md:2#L8", "readme.md", 8),
        ] {
            assert!(
                matches!(link(target), Some(Link::File {path, line:Some(n)}) if path==expected && n==row),
                "{target}"
            );
        }
        assert!(matches!(
            link("https://example.org:123"),
            Some(Link::External(_))
        ));
        assert!(matches!(link("dir/a%3A9"), Some(Link::File {path, line:None}) if path=="dir/a:9"));
    }

    #[test]
    fn routing_keeps_local_files_attachments_and_web_links_distinct() {
        assert!(
            matches!(link("https://attachments.codevisor.invalid/a%20b?name=hi"),Some(Link::Attachment(id)) if id=="a b")
        );
        assert!(
            matches!(link("https://example.com/file"),Some(Link::External(url)) if url=="https://example.com/file")
        );
        assert!(
            matches!(link("src/a%20file.rs#L21"),Some(Link::File {path, line:Some(21)}) if path=="src/a file.rs")
        );
        assert!(
            matches!(link(r"C:\repo\file.rs"),Some(Link::File {path, line: None}) if path==r"C:\repo\file.rs")
        );
        assert!(
            matches!(link("file:///D:/docs/hello%20world.pdf"),Some(Link::File {path, line: None}) if path=="D:/docs/hello world.pdf")
        );
        for invalid in [
            "javascript:alert(1)",
            "%2F%2Fremote",
            "%5C%5Cserver%5Cfile",
            "file%00name",
            "file://other/secret",
            "file:////server/path",
            "https%3A%2F%2Fexample.org%2Ffile",
            "data:text/html,test",
            "#anchor",
            "//other",
            "https://attachments.codevisor.invalid/%2e%2e",
            "https://attachments.codevisor.invalid/a%2Fb",
        ] {
            assert!(link(invalid).is_none(), "{invalid}");
        }
    }
}
