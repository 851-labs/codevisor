use super::{Listing, paths, scope};
use anyhow::{Result, ensure};
use desktop_core::Client;
use std::fmt;

pub(super) const FOLDER_CHANGED: &str =
    "The search folder changed. Clear the search and choose a folder again.";

#[derive(Debug)]
pub(super) struct Changed;

impl fmt::Display for Changed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(FOLDER_CHANGED)
    }
}

impl std::error::Error for Changed {}

#[derive(Clone, PartialEq)]
pub(super) enum Directory {
    Workspace,
    Selected { root: String, folder: String },
}

pub(super) fn entries(path: &str) -> String {
    format!("{}&showHidden=true", paths::fs("entries", path))
}

impl Directory {
    pub async fn recheck(&self, client: &Client) -> Result<()> {
        if let Self::Selected { root, folder } = self {
            verify(root, folder, |url| async move { client.get(&url).await }).await?;
        }
        Ok(())
    }

    pub async fn read<F: Future<Output = Result<Listing>>>(
        &self,
        url: String,
        get: impl Fn(String) -> F,
    ) -> Result<Listing> {
        if let Self::Selected { root, folder } = self {
            verify(root, folder, &get).await?;
        }
        get(url).await
    }

    pub async fn check(&self, client: &Client, target: &str) -> Result<()> {
        if let Self::Selected { root, folder } = self {
            ensure!(
                scope::same_folder(folder, target) || scope::relative(folder, target).is_some(),
                Changed
            );
            verify(root, target, |url| async move { client.get(&url).await }).await?;
        }
        Ok(())
    }
}

async fn verify<F: Future<Output = Result<Listing>>>(
    root: &str,
    folder: &str,
    get: impl Fn(String) -> F,
) -> Result<()> {
    let relative = scope::relative(root, folder).ok_or(Changed)?;
    let windows = paths::windows(root);
    let mut directory = root.to_owned();
    for name in relative.split(|c| c == '/' || windows && c == '\\') {
        let listing = get(entries(&directory)).await?;
        ensure!(
            listing
                .path
                .as_deref()
                .is_some_and(|path| scope::same_folder(&directory, path)),
            Changed
        );
        let target = paths::absolute(&directory, name);
        let mut matching = listing
            .entries
            .iter()
            .filter(|entry| scope::same_folder(&entry.path, &target));
        let entry = matching.next().ok_or(Changed)?;
        ensure!(
            matching.next().is_none()
                && entry.is_directory
                && !entry.is_symbolic_link
                && entry.name == name,
            Changed
        );
        directory = target;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Directory, Listing};
    use std::cell::RefCell;

    #[tokio::test]
    async fn an_unobserved_parent_replacement_stops_a_scoped_search_before_descending() {
        let query = "/v1/fs/search?path=%2Frepo%2Fapp%2Fdocs&query=readme";
        for link in [true, false] {
            let folder = Directory::Selected {
                root: "/repo".into(),
                folder: "/repo/app/docs".into(),
            };
            let requests = RefCell::new(Vec::new());
            let result = folder.read(query.to_owned(),|url| {
                let requests = &requests;
                async move {
                requests.borrow_mut().push(url.to_owned());
                let response = match url.as_str() {
                    "/v1/fs/entries?path=%2Frepo&showHidden=true" => serde_json::json!({"path":"/repo","entries":[
                        {"name":"app","path":"/repo/app","isDirectory":true,"isSymbolicLink":link}]}),
                    "/v1/fs/entries?path=%2Frepo%2Fapp&showHidden=true" => serde_json::json!({"path":"/repo/app","entries":[
                        {"name":"docs","path":"/repo/app/docs","isDirectory":true,"isSymbolicLink":false}]}),
                    actual if actual==query => serde_json::json!({"path":"/repo/app/docs","entries":[
                        {"name":"readme","path":"/repo/app/docs/readme","isDirectory":false}]}),
                    _ => panic!("Unexpected request"),
                };
                Ok(serde_json::from_value::<Listing>(response)?)
            }}).await;
            if link {
                assert!(result.is_err());
                assert_eq!(
                    requests.into_inner(),
                    ["/v1/fs/entries?path=%2Frepo&showHidden=true"]
                );
            } else {
                assert_eq!(result.unwrap().entries[0].path, "/repo/app/docs/readme");
            }
        }
    }
}
