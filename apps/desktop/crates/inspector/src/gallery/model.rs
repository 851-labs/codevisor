use desktop_core::segment;
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    #[serde(alias = "links", alias = "photos", rename = "media")]
    pub items: Vec<Item>,
    pub next_before: Option<String>,
}

#[derive(Deserialize, Clone)]
#[serde(untagged)]
pub enum Item {
    Media(Media),
    Link(Link),
}

#[derive(Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    pub attachment: Attachment,
    pub session_id: String,
    pub duration_seconds: Option<f64>,
}

#[derive(Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub name: String,
    pub file_id: String,
    pub mime_type: String,
    pub size_bytes: u64,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub title: Option<String>,
    pub url: String,
    pub session_id: String,
}

impl Link {
    pub fn address(&self) -> Option<url::Url> {
        let url = url::Url::parse(&self.url).ok()?;
        if !matches!(url.scheme(), "http" | "https")
            || !url.has_host()
            || url.as_str().starts_with(desktop_media::attachment::ORIGIN)
        {
            return None;
        }
        Some(url)
    }
}

impl Item {
    pub fn key(&self) -> &str {
        match self {
            Self::Media(m) => &m.attachment.file_id,
            Self::Link(l) => &l.url,
        }
    }
}

impl Media {
    pub fn url(&self) -> String {
        format!("/v1/files/{}", segment(&self.attachment.file_id))
    }
    pub fn video(&self) -> bool {
        self.attachment.mime_type.starts_with("video/")
    }

    pub fn target(&self) -> Option<String> {
        let file = &self.attachment;
        desktop_media::attachment_target(&file.file_id, &file.name, &file.mime_type)
    }
}

pub struct Group {
    files: Vec<Media>,
    index: usize,
}

impl Group {
    pub fn new(page: &Page, selected: &Media) -> Self {
        let files: Vec<_> = page
            .items
            .iter()
            .filter_map(|item| match item {
                Item::Media(file) => Some(file.clone()),
                Item::Link(_) => None,
            })
            .collect();
        match files
            .iter()
            .position(|m| m.attachment.file_id == selected.attachment.file_id)
        {
            Some(index) => Self { files, index },
            None => Self {
                files: vec![selected.clone()],
                index: 0,
            },
        }
    }

    pub fn current(&self) -> &Media {
        &self.files[self.index]
    }

    pub fn position(&self) -> Option<String> {
        (self.files.len() > 1).then(|| format!("{} of {}", self.index + 1, self.files.len()))
    }

    pub fn step(&mut self, forward: bool) -> bool {
        let count = self.files.len();
        if count < 2 {
            return false;
        }
        let offset = if forward { 1 } else { count - 1 };
        self.index = (self.index + offset) % count;
        true
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    pub title: Option<String>,
    pub description: Option<String>,
    pub site_name: Option<String>,
    pub image: Option<serde_json::Value>,
}

impl Page {
    pub fn empty() -> Self {
        Self {
            items: Vec::new(),
            next_before: None,
        }
    }
    pub fn merge(&mut self, mut page: Self, refresh: bool) {
        let mut known = HashSet::new();
        let valid = |item: &Item| match item {
            Item::Media(m) => !matches!(m.attachment.file_id.as_str(), "" | "." | ".."),
            Item::Link(l) => l.address().is_some(),
        };
        if refresh {
            page.items
                .retain(|item| valid(item) && known.insert(item.key().to_owned()));
            self.items
                .retain(|item| known.insert(item.key().to_owned()));
            if !self.items.is_empty() {
                page.next_before = self.next_before.take();
            }
            page.items.append(&mut self.items);
            *self = page;
        } else {
            known.extend(self.items.iter().map(|i| i.key().to_owned()));
            self.items.extend(
                page.items
                    .into_iter()
                    .filter(|item| valid(item) && known.insert(item.key().to_owned())),
            );
            self.next_before = page
                .next_before
                .filter(|n| Some(n) != self.next_before.as_ref());
        }
    }
}

pub fn duration(seconds: f64) -> String {
    let seconds = seconds.round() as u64;
    if seconds < 3600 {
        format!("{}:{:02}", seconds / 60, seconds % 60)
    } else {
        format!(
            "{}:{:02}:{:02}",
            seconds / 3600,
            seconds % 3600 / 60,
            seconds % 60
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn links(paths: &[&str], cursor: &str) -> Page {
        let links: Vec<_> = paths
            .iter()
            .map(|p| json!({"url":format!("https://example.org/{p}"),"sessionId":"s"}))
            .collect();
        serde_json::from_value(json!({"links":links,"nextBefore":cursor})).unwrap()
    }

    fn photos(ids: &[&str]) -> Page {
        let photos: Vec<_> = ids.iter().map(|id| json!({
            "attachment": {"fileId":id,"name":"clip.png","mimeType":"image/png","sizeBytes":42},
            "sessionId":"s"
        })).collect();
        serde_json::from_value(json!({"photos":photos})).unwrap()
    }

    #[test]
    fn lightbox_wraps_among_the_files_available_when_opened() {
        let mut page = photos(&["a", "b", "c"]);
        let Item::Media(selected) = &page.items[2] else {
            panic!("expected photo")
        };
        let mut group = Group::new(&page, selected);
        page.merge(photos(&["new", "a"]), true);
        page.merge(photos(&["d"]), false);

        assert_eq!(group.position().as_deref(), Some("3 of 3"));
        for (forward, expected) in [(true, "a"), (false, "c"), (false, "b")] {
            assert!(group.step(forward));
            assert_eq!(group.current().attachment.file_id, expected);
        }
    }

    #[test]
    fn a_stale_tile_previews_only_the_file_that_was_clicked() {
        let page = photos(&["selected"]);
        let Item::Media(selected) = &page.items[0] else {
            panic!("expected photo")
        };
        let mut group = Group::new(&photos(&["another"]), selected);
        assert_eq!(group.position(), None);
        assert!(!group.step(true));
        assert_eq!(group.current().attachment.file_id, "selected");
    }

    #[test]
    fn only_web_links_reach_browser_actions() {
        let links: Vec<_> = [
            "file:///tmp/document",
            "javascript:alert(1)",
            "https://ATTACHMENTS.codevisor.invalid/file",
            "https://example.org:8443/page?view=1#section",
        ]
        .into_iter()
        .map(|url| json!({"url":url, "sessionId":"s"}))
        .collect();
        let mut page = Page::empty();
        page.merge(
            serde_json::from_value(json!({"links": links})).unwrap(),
            true,
        );
        assert_eq!(
            page.items.iter().map(Item::key).collect::<Vec<_>>(),
            ["https://example.org:8443/page?view=1#section"]
        );
    }

    #[test]
    fn page_down_deduplicates_and_refresh_preserves_the_oldest_cursor() {
        let mut page = links(&["b", "c"], "older");
        page.merge(links(&["c", "d", "d"], "oldest"), false);
        page.merge(links(&["a", "b"], "fresh"), true);
        assert_eq!(
            page.items
                .iter()
                .map(|i| i.key().chars().last().unwrap())
                .collect::<String>(),
            "abcd"
        );
        assert_eq!(page.next_before.as_deref(), Some("oldest"));
        page.merge(links(&["e"], "oldest"), false);
        assert!(page.next_before.is_none());
    }

    #[test]
    fn decodes_video_attachments_and_formats_duration() {
        let page: Page = serde_json::from_value(json!({"media": [{
            "attachment": {
                "fileId": "a/b",
                "name": "video.mov",
                "mimeType": "video/quicktime",
                "sizeBytes": 42
            },
            "durationSeconds": 125.0,
            "sessionId": "s"
        }]}))
        .unwrap();
        let Item::Media(video) = &page.items[0] else {
            panic!("expected media")
        };
        assert_eq!(video.url(), "/v1/files/a%2Fb");
        assert!(video.video());
        assert_eq!(duration(video.duration_seconds.unwrap()), "2:05");
        assert_eq!(duration(59.5), "1:00");
        assert_eq!(duration(3603.), "1:00:03");
    }
}
