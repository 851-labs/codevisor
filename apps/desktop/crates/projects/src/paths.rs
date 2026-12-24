pub(crate) fn folder_key(path: &str) -> Option<String> {
    if path.contains('\0') {
        return None;
    }
    if windows(path) {
        let path = windows_path(path)?;
        let (root, rest) = windows_parts(&path)?;
        let tail = components(rest.split('/'));
        return Some(format!("{root}/{}", tail.join("/")));
    }
    let rest = path.strip_prefix('/')?;
    Some(format!("/{}", components(rest.split('/')).join("/")))
}

pub(crate) fn same_folder(left: &str, right: &str) -> bool {
    left == right || folder_key(left).is_some_and(|key| folder_key(right).as_ref() == Some(&key))
}

pub(crate) fn windows(path: &str) -> bool {
    drive(path) || path.starts_with(r"\\") || path.starts_with("//") && !path.starts_with("///")
}

pub(crate) fn valid_windows_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || matches!(
            stem.as_bytes(),
            [b'C', b'O', b'M', b'1'..=b'9'] | [b'L', b'P', b'T', b'1'..=b'9']
        );
    !device
        && !name.ends_with('.')
        && !name.contains(['/', '<', '>', ':', '"', '\\', '|', '?', '*'])
        && !name.chars().any(char::is_control)
}

pub(crate) fn join(parent: &str, name: &str) -> String {
    if !windows(parent) {
        return format!("{}/{name}", parent.trim_end_matches('/'));
    }
    let separator = if parent.contains('\\') { '\\' } else { '/' };
    format!("{}{separator}{name}", parent.trim_end_matches(['/', '\\']))
}

pub(crate) fn leaf(path: &str) -> &str {
    let is_windows = windows(path);
    path.rsplit(|c| c == '/' || is_windows && c == '\\')
        .find(|part| !part.is_empty())
        .unwrap_or(path)
}

pub(crate) fn browse_path(input: &str) -> Option<&str> {
    let path = input.trim();
    let home = path == "~" || path.starts_with("~/") || path.starts_with(r"~\");
    if (home && !path.contains('\0')) || folder_key(path).is_some() {
        return Some(path);
    }
    None
}

fn drive(path: &str) -> bool {
    matches!(
        path.as_bytes(),
        [b'a'..=b'z' | b'A'..=b'Z', b':', b'\\' | b'/', ..]
    )
}

fn windows_path(path: &str) -> Option<String> {
    let lower = path.replace('\\', "/").to_lowercase();
    if let Some(unc) = lower.strip_prefix("//?/unc/") {
        return Some(format!("//{unc}"));
    }
    if let Some(local) = lower.strip_prefix("//?/") {
        return drive(local).then(|| local.into());
    }
    Some(lower)
}

fn windows_parts(path: &str) -> Option<(&str, &str)> {
    if drive(path) {
        return Some(path.split_at(2));
    }
    let unc = path.strip_prefix("//")?;
    let mut parts = unc.splitn(3, '/');
    let host = parts.next()?;
    let share = parts.next()?;
    if [host, share]
        .iter()
        .any(|part| matches!(*part, "" | "." | ".." | "?"))
    {
        return None;
    }
    Some(path.split_at(2 + host.len() + 1 + share.len()))
}

fn components<'a>(parts: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut resolved = Vec::new();
    for part in parts {
        match part {
            "" | "." => {}
            ".." => {
                resolved.pop();
            }
            _ => resolved.push(part),
        }
    }
    resolved
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comparing_server_paths_keeps_network_roots_drives_and_unix_names_distinct() {
        for (left, right) in [
            (r"\\?\UNC\files\Code\..\Web", "//FILES/code/web/"),
            (r"\\?\C:\..\src\.\ui\", "c:/src/ui"),
            ("/src//./ui/demo/..", "/src/ui"),
            ("/../", "/"),
        ] {
            assert!(same_folder(left, right), "{left}");
        }
        for (left, right) in [
            ("/source/UI", "/source/ui"),
            ("/a/b", r"/a\b"),
            ("D:/app", "C:/app"),
            (r"\\files\Code\a", "/files/Code/a"),
            (r"\\files\Code\a", r"\\files\Data\a"),
        ] {
            assert!(!same_folder(left, right), "{left}");
        }
    }

    #[test]
    fn go_to_preserves_machine_paths_and_leaves_home_expansion_to_the_server() {
        for path in [
            "~",
            "~/a #1",
            r"~\source",
            r"\\host\share",
            "D:/App",
            "/a+b/%20",
        ] {
            assert_eq!(browse_path(&format!(" {path} ")), Some(path));
        }
        for path in [
            "",
            ".",
            "a",
            "C:app",
            r"\\host",
            r"\\.\pipe\demo",
            "/a\0b",
            "~/\0",
        ] {
            assert_eq!(browse_path(path), None, "{path}");
        }
    }
}
