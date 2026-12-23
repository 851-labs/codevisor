//! Paths describe the server's filesystem, which can differ from the host's.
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

fn windows(path: &str) -> bool {
    path.starts_with(r"\\")
        || matches!(path.as_bytes(), [letter, b':', b'/' | b'\\', ..] if letter.is_ascii_alphabetic())
}

pub fn absolute(cwd: &str, path: &str) -> String {
    if cwd.is_empty() || path.starts_with('/') || windows(path) || path.starts_with("~/") {
        return path.to_owned();
    }
    if windows(cwd) {
        return format!(
            "{}\\{}",
            cwd.trim_end_matches(['/', '\\']),
            path.replace('/', "\\")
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
