use crate::paths;
use desktop_core::segment;
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    #[serde(alias = "links", rename = "media")]
    pub items: Vec<Item>,
    pub next_before: Option<String>,
}

#[derive(Deserialize, Clone)]
#[serde(untagged)]
pub enum Item {
    Media(Media),
    Link(Link),
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    pub attachment: Attachment,
    pub session_id: String,
    pub duration_seconds: Option<f64>,
}

#[derive(Deserialize, Clone)]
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
            Item::Media(m) => !m.attachment.file_id.is_empty(),
            Item::Link(l) => paths::web_url(&l.url),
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
        let page:Page=serde_json::from_value(json!({"media":[{"attachment":{"fileId":"a/b","name":"video.mov","mimeType":"video/quicktime","sizeBytes":42},"durationSeconds":125.0,"sessionId":"s"}]})).unwrap();
        let Item::Media(video) = &page.items[0] else {
            panic!("expected media")
        };
        assert_eq!(video.url(), "/v1/files/a%2Fb");
        assert!(video.video());
        assert_eq!(duration(video.duration_seconds.unwrap()), "2:05");
        assert_eq!(duration(3603.), "1:00:03");
    }
}
