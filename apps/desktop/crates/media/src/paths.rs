use desktop_core::segment;

pub fn workspace(id: &str, resource: &str) -> String {
    format!("/v1/workspaces/{}/{resource}", segment(id))
}

pub fn session(id: &str, resource: &str) -> String {
    format!("/v1/sessions/{}/{resource}", segment(id))
}

pub fn fs(resource: &str, path: &str) -> String {
    format!("/v1/fs/{resource}?path={}", segment(path))
}

pub fn windows(path: &str) -> bool {
    path.starts_with(r"\\")
        || matches!(path.as_bytes(), [letter, b':', b'/' | b'\\', ..] if letter.is_ascii_alphabetic())
}

pub fn same_windows_path(left: &str, right: &str) -> bool {
    let normalized = |byte: u8| match byte {
        b'\\' => b'/',
        byte => byte.to_ascii_lowercase(),
    };
    left.len() == right.len()
        && left
            .bytes()
            .map(normalized)
            .eq(right.bytes().map(normalized))
}

pub fn renamed(path: &str, from: &str, to: &str) -> Option<String> {
    if from.is_empty() || to.is_empty() || from == to {
        return None;
    }
    let (prefix, suffix) = path.split_at_checked(from.len())?;
    let windows = windows(from);
    if prefix != from && !(windows && same_windows_path(prefix, from)) {
        return None;
    }
    if suffix.is_empty() {
        return Some(to.to_owned());
    }
    let child = if windows {
        suffix.strip_prefix(['/', '\\'])?
    } else {
        suffix.strip_prefix('/')?
    };
    Some(join(to, child))
}

pub fn absolute(cwd: &str, path: &str) -> String {
    if cwd.is_empty() || path.starts_with('/') || windows(path) || path.starts_with("~/") {
        return path.to_owned();
    }
    join(cwd, path)
}

fn join(cwd: &str, path: &str) -> String {
    if windows(cwd) {
        let separator = if cwd.as_bytes().get(2) == Some(&b'/') {
            "/"
        } else {
            "\\"
        };
        return format!(
            "{}{separator}{}",
            cwd.trim_end_matches(['/', '\\']),
            path.replace(['/', '\\'], separator)
        );
    }
    format!("{}/{}", cwd.trim_end_matches('/'), path)
}

pub fn relative(cwd: &str, path: &str) -> String {
    if windows(cwd) {
        let root = cwd.replace('\\', "/");
        let path = path.replace('\\', "/");
        let prefix = format!("{}/", root.trim_end_matches('/'));
        if path
            .get(..prefix.len())
            .is_some_and(|p| p.eq_ignore_ascii_case(&prefix))
        {
            return path[prefix.len()..].to_owned();
        }
        return path;
    }
    path.strip_prefix(cwd.trim_end_matches('/'))
        .and_then(|p| p.strip_prefix('/'))
        .unwrap_or(path)
        .to_owned()
}

pub fn name(path: &str) -> &str {
    if windows(path) {
        path.rsplit(['/', '\\']).next().unwrap_or(path)
    } else {
        path.rsplit('/').next().unwrap_or(path)
    }
}

pub fn parent(path: &str) -> &str {
    let end = path.len() - name(path).len();
    if end == 1 || (windows(path) && end == 3) {
        return &path[..end];
    }
    &path[..end.saturating_sub(1)]
}

pub fn extension(path: &str) -> String {
    name(path)
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

pub fn valid_git_path(path: &str, windows: bool) -> bool {
    if self::windows(path) || path.starts_with("~/") || path.contains('\0') {
        return false;
    }
    if windows && path.contains(['\\', ':']) {
        return false;
    }
    path.split('/').all(|part| {
        !matches!(part, "" | "." | ".." | ".git")
            && !(windows && (part.eq_ignore_ascii_case(".git") || part.ends_with([' ', '.'])))
    })
}

pub fn valid_leaf(name: &str) -> bool {
    !matches!(name.trim(), "" | "." | "..") && !name.contains(['/', '\\', '\0'])
}

pub fn web_url(text: &str) -> bool {
    url::Url::parse(text)
        .is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.has_host())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_paths_are_independent_of_client_os() {
        for (root, path, expected) in [
            ("/", "src/test.rs", "/src/test.rs"),
            ("C:/work", "src/a", "C:/work/src/a"),
            ("/app/", "tools/a\\b", "/app/tools/a\\b"),
            (r"C:\", "src/a", r"C:\src\a"),
            (r"\\server\share", "README", r"\\server\share\README"),
        ] {
            assert_eq!(absolute(root, path), expected);
            assert_eq!(relative(root, expected), path);
            assert_eq!(absolute(parent(expected), name(expected)), expected);
        }
        assert_eq!(relative("C:/Work", r"c:\Work\a.txt"), "a.txt");
        assert_eq!(relative("/repo", "/repo2/a"), "/repo2/a");
        assert_eq!(absolute("/repo", "/other/a"), "/other/a");
        assert_eq!(absolute("/repo", "~/a"), "~/a");
    }

    #[test]
    fn follow_rename_matches_the_file_or_a_descendant_on_the_server_os() {
        let file = |path| renamed(path, "/repo/docs", "/repo/notes");
        assert_eq!(file("/repo/docs").as_deref(), Some("/repo/notes"));
        assert_eq!(
            file("/repo/docs/🦊.md").as_deref(),
            Some("/repo/notes/🦊.md")
        );
        assert!(file("/repo/docs_old/a").is_none());
        assert!(file(r"/repo/docs\a").is_none());
        assert!(file("/repo/Docs").is_none());
        assert!(file("/repo/🐌").is_none());
        assert_eq!(
            renamed("c:/project/a.md", r"C:\Project", r"C:\Work").as_deref(),
            Some(r"C:\Work\a.md")
        );
        assert_eq!(
            renamed(r"C:\old\dir\a.md", "C:/old", "C:/new").as_deref(),
            Some("C:/new/dir/a.md")
        );
    }

    #[test]
    fn route_segments_and_queries_cannot_change_endpoints() {
        assert_eq!(
            fs("entries", "/a b/#&?+"),
            "/v1/fs/entries?path=%2Fa%20b%2F%23%26%3F%2B"
        );
        assert_eq!(session("a/b", "jobs"), "/v1/sessions/a%2Fb/jobs");
        for bad in ["..", ".", "  ", "/root", "../item", r"C:\path", "a\0b"] {
            assert!(!valid_leaf(bad));
        }
        assert!(valid_leaf(".env"));
        assert!(web_url("https://example.org"));
        assert!(!web_url("file:///tmp/data"));
    }
}
