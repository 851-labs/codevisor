use crate::{
    document::{self, Issue, Snapshot},
    paths, preview,
};
use desktop_core::{Client, segment};
use percent_encoding::percent_decode_str;

const ORIGIN: &str = "https://attachments.codevisor.invalid/";
const TEXT_LIMIT: u64 = 4 * 1024 * 1024;

#[derive(Clone, Debug)]
struct Attachment {
    name: String,
    url: String,
}

#[derive(Clone, Debug)]
pub(crate) struct Location {
    pub path: String,
    attachment: Option<Attachment>,
}

fn leaf(value: &str) -> bool {
    paths::valid_leaf(value) && !value.chars().any(char::is_control)
}

fn basename(name: &str) -> Option<&str> {
    name.rsplit(['/', '\\']).next().filter(|s| leaf(s))
}

pub(crate) fn attachment_target(id: &str, name: &str, mime: &str) -> Option<String> {
    if !leaf(id) || id.contains('#') {
        return None;
    }
    let name = preview::typed_name(basename(name)?, mime);
    Some(format!("{ORIGIN}{}?name={}", segment(id), segment(&name)))
}

impl Attachment {
    fn parse(target: &str) -> Option<Self> {
        let (id, query) = target.strip_prefix(ORIGIN)?.split_once('?')?;
        let id = percent_decode_str(id).decode_utf8().ok()?;
        if !leaf(&id) || id.contains('#') {
            return None;
        }
        let query = query.split('#').next()?;
        let name = query
            .split('&')
            .find_map(|pair| pair.strip_prefix("name="))?;
        let name = percent_decode_str(name).decode_utf8().ok()?;
        Some(Self {
            name: basename(&name)?.to_owned(),
            url: format!("/v1/files/{}", segment(&id)),
        })
    }
}

impl Location {
    pub fn new(cwd: &str, path: &str) -> Self {
        if let Some(attachment) = Attachment::parse(path) {
            Self {
                path: path.to_owned(),
                attachment: Some(attachment),
            }
        } else {
            Self {
                path: if path.is_empty() || path == cwd {
                    cwd.to_owned()
                } else {
                    paths::absolute(cwd, path)
                },
                attachment: None,
            }
        }
    }

    pub fn saved(&self) -> bool {
        self.attachment.is_some()
    }

    pub fn name(&self) -> &str {
        self.attachment
            .as_ref()
            .map_or_else(|| paths::name(&self.path), |file| &file.name)
    }

    pub fn url(&self) -> String {
        self.attachment
            .as_ref()
            .map_or_else(|| paths::fs("file", &self.path), |file| file.url.clone())
    }

    pub async fn read(
        self,
        client: Client,
        version: Option<String>,
        retry_missing: bool,
    ) -> Result<Option<Snapshot>, Issue> {
        let Some(file) = self.attachment else {
            return document::read(client, self.path, version, retry_missing).await;
        };
        let response = preview::fetch(&client, &file.url).await?;
        let length = response.content_length().unwrap_or_default();
        let bytes = if length > TEXT_LIMIT {
            None
        } else {
            Some(preview::bytes(response, TEXT_LIMIT).await?)
        };
        Ok(Some(saved_copy(self.path, length, bytes)))
    }
}

fn saved_copy(path: String, length: u64, bytes: Option<Vec<u8>>) -> Snapshot {
    let size = bytes.as_ref().map_or(length, |bytes| bytes.len() as u64);
    let content = bytes
        .filter(|bytes| !bytes.contains(&0))
        .and_then(|bytes| String::from_utf8(bytes).ok());
    Snapshot {
        path,
        content,
        size,
        version: "saved-copy".into(),
        writable: false,
        reason: Some("This attachment is a saved copy and is read-only.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::Buffer;

    #[test]
    fn saved_attachments_round_trip_through_a_single_authenticated_file_route() {
        let target = attachment_target("a ?b", "dir/C++ & #1", "application/pdf").unwrap();
        let location = Location::new("/repo", &target);
        assert_eq!(location.path, target);
        assert_eq!(location.name(), "C++ & #1.pdf");
        assert_eq!(location.url(), "/v1/files/a%20%3Fb");
        assert!(location.saved());
        let swift = Location::new("/repo", &format!("{ORIGIN}id?name=C++.md"));
        assert_eq!(swift.name(), "C++.md");
        let machine = Location::new("/repo", "C++.md");
        assert_eq!(machine.path, "/repo/C++.md");
        assert_eq!(machine.url(), "/v1/fs/file?path=%2Frepo%2FC%2B%2B.md");
    }

    #[test]
    fn invalid_attachment_targets_cannot_change_the_machine_endpoint() {
        for id in ["", ".", "..", "%2e%2e", "a%2fb", "a/b", r"a\b", "%00"] {
            assert!(!Location::new("/", &format!("{ORIGIN}{id}?name=a.jpg")).saved());
        }
        assert!(
            !Location::new(
                "/",
                "https://attachments.codevisor.invalid.example/id?name=test"
            )
            .saved()
        );
        assert!(attachment_target("../x", "photo.jpg", "").is_none());
        assert!(attachment_target("x", "../", "").is_none());
    }

    #[test]
    fn a_saved_copy_cannot_be_edited_or_autosaved_and_binary_bytes_are_not_text() {
        let snapshot = saved_copy("target".into(), 0, Some("hello 🌎".as_bytes().to_vec()));
        assert_eq!(snapshot.content.as_deref(), Some("hello 🌎"));
        assert_eq!(snapshot.size, 10);
        let mut buffer = Buffer::default();
        buffer.receive(None, Ok(Some(snapshot)), &"".into());
        assert!(!buffer.editable());
        assert!(buffer.begin(&"edit".into(), false).is_none());
        for bytes in [vec![0], vec![0xff]] {
            assert!(saved_copy(String::new(), 0, Some(bytes)).content.is_none());
        }
        assert!(
            saved_copy(String::new(), TEXT_LIMIT + 1, None)
                .content
                .is_none()
        );
    }
}
