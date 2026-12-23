use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use serde::Deserialize;
use serde_json::json;

use crate::catalog::is_windows;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    pub name: String,
    pub path: String,
    pub is_git_repo: bool,
}

#[derive(Deserialize)]
pub(super) struct Directory {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<Entry>,
}

impl Directory {
    pub async fn list(client: &Client, path: &str, hidden: bool) -> Result<Self> {
        let url = format!("/v1/fs/list?path={}&showHidden={hidden}", segment(path));
        let folder: Self = client.get(&url).await?;
        ensure!(
            !folder.path.is_empty(),
            "The server returned an empty folder path."
        );
        Ok(folder)
    }

    pub fn child_path(&self, input: &str) -> Result<String> {
        let name = input.trim();
        ensure!(!name.is_empty(), "Enter a folder name.");
        ensure!(
            !matches!(name, "." | ".."),
            "Choose a different folder name."
        );
        let windows = is_windows(&self.path);
        ensure!(
            !name.contains(['/', '\0']) && (!windows || valid_windows_name(name)),
            "The folder name contains an invalid character."
        );
        let exists = self
            .entries
            .iter()
            .any(|entry| entry.name == name || windows && entry.name.eq_ignore_ascii_case(name));
        ensure!(!exists, "A folder named “{name}” already exists here.");

        let separator = if windows && self.path.contains('\\') {
            '\\'
        } else {
            '/'
        };
        Ok(format!(
            "{}{separator}{name}",
            self.path.trim_end_matches(separator)
        ))
    }
}

fn valid_windows_name(name: &str) -> bool {
    !name.ends_with('.')
        && !name.contains(['<', '>', ':', '"', '\\', '|', '?', '*'])
        && !name.chars().any(char::is_control)
}

pub(super) async fn mkdir(client: &Client, path: &str) -> Result<String> {
    #[derive(Deserialize)]
    struct Created {
        path: String,
    }
    let created: Created = client
        .post("/v1/fs/mkdir", &json!({ "path": path }))
        .await?;
    ensure!(
        !created.path.is_empty(),
        "The server returned an empty folder path."
    );
    Ok(created.path)
}

/// Reload only as far as the still-visible selection chain. Hiding an entry
/// must also hide all of the columns reached through it.
pub(super) async fn reload(
    client: &Client,
    paths: Vec<String>,
    hidden: bool,
) -> Result<Vec<Directory>> {
    let mut directories: Vec<Directory> = vec![];
    for path in paths {
        if let Some(parent) = directories.last()
            && !parent.entries.iter().any(|entry| entry.path == path)
        {
            break;
        }
        directories.push(Directory::list(client, &path, hidden).await?);
    }
    Ok(directories)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(path: &str) -> Directory {
        Directory {
            path: path.into(),
            parent: None,
            entries: vec![Entry {
                name: "Docs".into(),
                path: "Docs".into(),
                is_git_repo: false,
            }],
        }
    }

    #[test]
    fn folder_creation_is_a_single_component_on_the_server_platform() {
        for (parent, expected) in [
            ("/", "/R&D #1"),
            ("/home/user", "/home/user/R&D #1"),
            (r"C:\", r"C:\R&D #1"),
            ("D:/src", "D:/src/R&D #1"),
            (r"\\files\share", r"\\files\share\R&D #1"),
        ] {
            let listing = folder(parent);
            assert_eq!(listing.child_path(" R&D #1 ").unwrap(), expected);
            for invalid in [" ", "..", ".", "../escape", "a/b", "x\0", " Docs "] {
                assert!(listing.child_path(invalid).is_err(), "{parent} {invalid}");
            }
        }
        let windows = folder(r"D:\Projects");
        for invalid in [r"..\elsewhere", "bad:", "docs", "trailing.", "*", "a<b"] {
            assert!(windows.child_path(invalid).is_err(), "{invalid}");
        }
        assert_eq!(folder("/tmp").child_path(r"a\b").unwrap(), r"/tmp/a\b");
    }
}
