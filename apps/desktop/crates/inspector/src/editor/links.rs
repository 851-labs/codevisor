use crate::{FileRoute, location::Location, paths};
use percent_encoding::percent_decode_str;

pub(super) fn has_markup(name: &str) -> bool {
    matches!(
        paths::extension(name).as_str(),
        "md" | "mdx" | "markdown" | "html" | "htm"
    )
}

pub(super) fn markdown_body(text: &str) -> &str {
    fn fence(line: &str) -> &str {
        line.trim_end_matches([' ', '\t', '\r', '\n'])
    }
    let body = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = body.split_inclusive('\n');
    let Some(line) = lines.next() else {
        return text;
    };
    if fence(line) != "---" {
        return text;
    }
    let mut offset = line.len();
    for line in lines {
        offset += line.len();
        if matches!(fence(line), "---" | "...") {
            return &body[offset..];
        }
    }
    text
}

pub(super) fn route(source: &Location, target: &str) -> Option<FileRoute> {
    let (file, line) = resolve(source, target)?;
    Some(reveal(file, line))
}

impl FileRoute {
    pub fn from_document(root: &str, decoded: &str, line: Option<u32>) -> Option<Self> {
        if decoded.is_empty() || decoded.chars().any(char::is_control) {
            return None;
        }
        let file = if decoded.starts_with("https://") {
            let file = Location::new("", decoded);
            file.saved().then_some(file)?
        } else {
            if decoded.starts_with("//") || decoded.starts_with(r"\\") || decoded.contains("://") {
                return None;
            }
            Location::new("", &normalize(root, decoded)?)
        };
        Some(reveal(file, line))
    }
}

fn reveal(file: Location, line: Option<u32>) -> FileRoute {
    let rendered = line.is_none() && has_markup(file.name());
    FileRoute::Reveal {
        path: file.path,
        line,
        rendered,
    }
}

pub(super) fn image(source: &Location, target: &str) -> Option<Location> {
    let (file, _) = resolve(source, target)?;
    if source.saved() && !file.saved() {
        return None;
    }
    Some(file)
}

fn resolve(source: &Location, target: &str) -> Option<(Location, Option<u32>)> {
    let (raw, anchor) = target
        .split_once('#')
        .map_or((target, None), |(raw, fragment)| {
            (raw, fragment_line(fragment))
        });
    if raw.starts_with("https://") {
        let file = Location::new("", raw);
        return file.saved().then_some((file, anchor));
    }
    let (raw, line) = numbered_path(raw);
    let file_url = raw.starts_with("file:///");
    let raw = if file_url {
        raw.strip_prefix("file://")?.split('?').next()?
    } else {
        raw
    };
    let decoded = percent_decode_str(raw).decode_utf8().ok()?;
    let mut path = decoded.as_ref();
    if file_url && let Some(drive) = path.strip_prefix('/').filter(|p| paths::windows(p)) {
        path = drive;
    }
    if path.is_empty()
        || path.starts_with("//")
        || path.starts_with(r"\\")
        || path.chars().any(char::is_control)
    {
        return None;
    }
    if !paths::windows(path)
        && path.split_once(':').is_some_and(|(scheme, _)| {
            scheme.starts_with(|c: char| c.is_ascii_alphabetic())
                && scheme
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
        })
    {
        return None;
    }
    let directory = if source.saved() {
        ""
    } else {
        paths::parent(&source.path)
    };
    let path = normalize(directory, path)?;
    Some((Location::new("", &path), anchor.or(line)))
}

fn normalize(directory: &str, path: &str) -> Option<String> {
    let windows = paths::windows(directory) || paths::windows(path);
    let mut absolute = if windows && path.starts_with(['/', '\\']) {
        format!("{}{path}", directory.get(..2)?)
    } else {
        paths::absolute(directory, path)
    };
    if windows {
        absolute = absolute.replace('\\', "/");
    }
    let root = if absolute.starts_with("~/") {
        2
    } else if absolute.starts_with("//") {
        absolute.match_indices('/').nth(3)?.0 + 1
    } else if absolute.starts_with('/') {
        1
    } else if paths::windows(&absolute) {
        3
    } else {
        return None;
    };
    let (root, suffix) = absolute.split_at(root);
    let mut parts = Vec::new();
    for component in suffix.split('/') {
        match component {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            name if windows && name.contains(':') => return None,
            name => parts.push(name),
        }
    }
    let mut path = format!("{root}{}", parts.join("/"));
    if suffix.ends_with('/') && !path.ends_with('/') {
        path.push('/');
    }
    Some(path)
}

fn digits(s: &str) -> Option<u32> {
    s.bytes()
        .all(|c| c.is_ascii_digit())
        .then(|| s.parse().ok())
        .flatten()
}

fn fragment_line(fragment: &str) -> Option<u32> {
    let fragment = fragment.strip_prefix('L')?;
    if let Some((start, end)) = fragment.split_once('-') {
        digits(end.strip_prefix('L').unwrap_or(end))?;
        return digits(start);
    }
    digits(fragment)
}

fn numbered_path(path: &str) -> (&str, Option<u32>) {
    let Some((before, last)) = path.rsplit_once(':') else {
        return (path, None);
    };
    let Some(last) = digits(last) else {
        return (path, None);
    };
    if let Some((path, line)) = before.rsplit_once(':')
        && let Some(line) = digits(line)
    {
        return (path, Some(line));
    }
    (before, Some(last))
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_media::attachment_target;

    #[test]
    fn frontmatter_is_removed_only_if_the_leading_block_closes() {
        for (input, expected) in [
            (
                "\u{feff}--- \t\r\ntitle: Test\r\n... \r\n# Hello",
                "# Hello",
            ),
            ("---\n---\n\nBody", "\nBody"),
            ("---\na: b\n---", ""),
            ("---\ntitle: unclosed\n", "---\ntitle: unclosed\n"),
            ("---\n   ---\nword", "---\n   ---\nword"),
            ("----\na\n---", "----\na\n---"),
            ("\n---\na\n---", "\n---\na\n---"),
        ] {
            assert_eq!(markdown_body(input), expected);
        }
    }

    #[test]
    fn file_links_reveal_the_line_or_the_rendered_document() {
        let source = Location::new("", "/project/docs/index.md");
        for (target, path, line, rendered) in [
            (
                "../src/./main.rs:12:3",
                "/project/src/main.rs",
                Some(12),
                false,
            ),
            (
                "file:///tmp/file%20name.md#L4-L12",
                "/tmp/file name.md",
                Some(4),
                false,
            ),
            ("/readme.md#L25-27", "/readme.md", Some(25), false),
            ("../../../../guide.HTML#examples", "/guide.HTML", None, true),
            (
                "../icons/%23blue.svg",
                "/project/icons/#blue.svg",
                None,
                false,
            ),
            ("~/docs/../README.markdown", "~/README.markdown", None, true),
            ("./examples/", "/project/docs/examples/", None, false),
        ] {
            assert_eq!(
                route(&source, target),
                Some(FileRoute::Reveal {
                    path: path.into(),
                    line,
                    rendered
                }),
                "{target}"
            );
        }
    }

    #[test]
    fn attachment_links_reuse_the_same_file_and_show_source_for_line_anchors() {
        let source = Location::new("", "/repo/doc.md");
        let attachment = attachment_target("example", "C++ #1.md", "").unwrap();
        for (fragment, line, rendered) in [("#L12-L14", Some(12), false), ("#overview", None, true)]
        {
            assert_eq!(
                route(&source, &format!("{attachment}{fragment}")),
                Some(FileRoute::Reveal {
                    path: attachment.clone(),
                    line,
                    rendered,
                })
            );
        }
    }

    #[test]
    fn opening_decoded_chat_links_preserves_literal_names_and_line_numbers() {
        let saved = attachment_target("test", "nested/README.md", "").unwrap();
        for (root, input, line, path, rendered) in [
            (
                "/repo",
                "./docs/index.md",
                None,
                "/repo/docs/index.md",
                true,
            ),
            ("/repo", "index.md", Some(14), "/repo/index.md", false),
            ("/repo", "a#L23", None, "/repo/a#L23", false),
            ("/repo", "name:45", None, "/repo/name:45", false),
            ("/repo", "a%25.md", None, "/repo/a%25.md", true),
            (
                r"C:\work",
                r"dir\file.rs",
                Some(5),
                "C:/work/dir/file.rs",
                false,
            ),
            ("/repo", saved.as_str(), None, saved.as_str(), true),
        ] {
            assert_eq!(
                FileRoute::from_document(root, input, line),
                Some(FileRoute::Reveal {
                    path: path.into(),
                    line,
                    rendered,
                }),
                "{input}"
            );
        }
        for invalid in [
            "",
            "//share/f",
            r"\\network\host",
            "https://example.org",
            "a\nb",
            "file://remote/a",
        ] {
            assert_eq!(FileRoute::from_document("/repo", invalid, None), None);
        }
    }

    #[test]
    fn windows_links_preserve_drives_and_do_not_escape_share_roots() {
        let src = Location::new("", r"C:\work\docs\a.md");
        for (target, expected) in [
            (r"..\guide.md", "C:/work/guide.md"),
            ("/notes.md", "C:/notes.md"),
            ("file:///D:/%23draft.md", "D:/#draft.md"),
            (r"D:\docs\index.md", "D:/docs/index.md"),
        ] {
            assert_eq!(resolve(&src, target).unwrap().0.path, expected);
        }
        assert_eq!(resolve(&src, r"..\lib.rs:24:5").unwrap().1, Some(24));
        assert!(resolve(&src, "./src:stream").is_none());
        let share = Location::new("", r"\\server\share\docs\a.md");
        assert_eq!(
            resolve(&share, "../../a").unwrap().0.path,
            "//server/share/a"
        );
    }

    #[test]
    fn links_and_images_do_not_turn_arbitrary_urls_into_authenticated_requests() {
        let src = Location::new("", "/repo/notes.md");
        for target in [
            "",
            "#local",
            "javascript:alert(1)",
            "https://example.org/file",
            "file://host/id",
            "//remote/a",
            r"\\remote\a",
            "%2f%2fhost/a",
            "data:text/plain,a",
            "a%00b",
        ] {
            assert!(resolve(&src, target).is_none(), "{target}");
        }
        let target = attachment_target("id", "doc.md", "").unwrap();
        let saved = Location::new("", &target);
        assert_eq!(image(&src, &target).unwrap().url(), "/v1/files/id");
        assert!(image(&saved, "/repo/secret").is_none());
        assert!(image(&saved, "relative.jpg").is_none());
    }
}
