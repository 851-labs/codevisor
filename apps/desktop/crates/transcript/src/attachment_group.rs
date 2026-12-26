use crate::{
    media::File,
    rows::{Line, Row},
    tool::Part,
};
use std::collections::HashSet;

pub(crate) struct Group {
    files: Vec<File>,
    index: usize,
    pub from_composer: bool,
}

impl Group {
    pub fn composer(files: impl Iterator<Item = Option<File>>, selected: usize) -> Option<Self> {
        let mut group = Vec::new();
        let mut current = None;
        for (index, file) in files.enumerate() {
            let Some(file) = file else {
                continue;
            };
            if index == selected {
                current = Some(group.len());
            } else if !file.previewable() {
                continue;
            }
            group.push(file);
        }
        Some(Self {
            files: group,
            index: current?,
            from_composer: true,
        })
    }

    pub fn new(current: File, row_id: &str, rows: &[Line], session: &str) -> Self {
        let owner = rows
            .iter()
            .find(|line| line.id() == row_id)
            .and_then(Line::message);
        if let Some(row) = owner {
            let mut seen = HashSet::new();
            let mut files = siblings(row, session);
            files.retain(|file| file.previewable() && seen.insert(file.source.clone()));
            if let Some(index) = files.iter().position(|file| file.source == current.source) {
                files[index] = current;
                return Self {
                    files,
                    index,
                    from_composer: false,
                };
            }
        }
        Self {
            files: vec![current],
            index: 0,
            from_composer: false,
        }
    }

    pub fn index(&self) -> usize {
        self.index
    }

    pub fn current(&self) -> &File {
        &self.files[self.index]
    }

    pub fn can_page(&self) -> bool {
        self.files.len() > 1
    }

    pub fn position(&self) -> Option<String> {
        self.can_page()
            .then(|| format!("{} of {}", self.index + 1, self.files.len()))
    }

    pub fn step(&mut self, delta: isize) -> bool {
        if !self.can_page() {
            return false;
        }
        self.index = (self.index as isize + delta).rem_euclid(self.files.len() as isize) as usize;
        true
    }
}

fn siblings(row: &Row, session: &str) -> Vec<File> {
    if let Some(tool) = row.tool() {
        return tool
            .parts
            .iter()
            .filter_map(|part| match part {
                Part::Image(uri) => Some(File::inline(uri.clone())),
                Part::Attachment(file) => Some(File::attachment(file)),
                _ => None,
            })
            .collect();
    }
    let attachments = &row.turn.item.attachments;
    if row.turn.item.role == "user" {
        return attachments.iter().map(File::attachment).collect();
    }
    row.turn.projection().gallery(session).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        model::History,
        rows::{Disclosure, timeline},
        tests::{assistant, page},
    };
    use serde_json::json;

    #[test]
    fn paging_back_to_a_link_keeps_the_clicked_line_of_a_repeated_attachment() {
        let mut item = assistant("reply", 1);
        item["text"] = "[first](https://attachments.codevisor.invalid/s#L4) [second](https://attachments.codevisor.invalid/s#L9-L12)".into();
        item["attachments"] = json!([
            {"fileId":"s","name":"src.rs","mimeType":"text/plain"},
            {"fileId":"plot","name":"plot.png","mimeType":"image/png"}
        ]);
        let mut history = History::default();
        history.snapshot(page(vec![item], 0, None));
        let rows = timeline(&history, &Disclosure::default());
        let projection = history.turns[0].projection();
        let second = projection.gallery("session").nth(1).unwrap();
        assert_eq!(second.line, Some(9));
        let mut group = Group::new(second, rows[0].id(), &rows, "session");
        assert_eq!(group.position().as_deref(), Some("1 of 2"));
        group.step(1);
        assert_eq!(group.current().line, None);
        group.step(-1);
        assert_eq!(group.current().line, Some(9));
        assert_eq!(
            group.current().target().unwrap(),
            "https://attachments.codevisor.invalid/s?name=src.rs"
        );
    }

    #[test]
    fn paging_includes_images_embedded_in_a_markdown_table() {
        let mut item = assistant("answer", 1);
        item["text"] = "![Before](https://attachments.codevisor.invalid/b)\n\n| Chart |\n| --- |\n| ![Image](https://attachments.codevisor.invalid/c) |\n\n![After](https://attachments.codevisor.invalid/a)".into();
        item["attachments"] = json!([
            {"fileId":"a","name":"after.png","mimeType":"image/png"},
            {"fileId":"b","name":"before.png","mimeType":"image/png"},
            {"fileId":"c","name":"chart.png","mimeType":"image/png"}
        ]);
        let mut history = History::default();
        history.snapshot(page(vec![item], 0, None));
        let file = File::attachment(&history.turns[0].item.attachments[2]);
        let rows = timeline(&history, &Disclosure::default());
        let mut group = Group::new(file, rows[0].id(), &rows, "session");
        assert_eq!(group.position().as_deref(), Some("2 of 3"));
        group.step(1);
        assert_eq!(group.current().name, "after.png");
        group.step(1);
        assert_eq!(group.current().name, "before.png");
    }

    #[test]
    fn paging_follows_markdown_order_wraps_and_stays_inside_one_turn() {
        let mut item = assistant("reply", 1);
        item["text"]="![b](https://attachments.codevisor.invalid/b) ![b](https://attachments.codevisor.invalid/b) [a](https://attachments.codevisor.invalid/a)".into();
        item["attachments"] = json!([
            {"fileId":"a","name":"notes.txt","mimeType":"text/plain","kind":"file"},
            {"fileId":"b","name":"art.png","mimeType":"image/png","kind":"image"},
            {"fileId":"other","name":"project.zip","mimeType":"application/zip","kind":"file"}
        ]);
        let mut next = assistant("next", 2);
        next["attachments"] =
            json!([{"fileId":"c","name":"other.png","mimeType":"image/png","kind":"image"}]);
        let mut history = History::default();
        history.snapshot(page(vec![item, next], 0, None));
        let rows = timeline(&history, &Disclosure::default());
        let mut group = Group::new(
            File::attachment(&history.turns[0].item.attachments[0]),
            rows[0].id(),
            &rows,
            "session",
        );
        assert_eq!(group.position().as_deref(), Some("2 of 2"));
        group.step(1);
        assert_eq!(group.current().name, "art.png");
        group.step(-1);
        assert_eq!(group.current().name, "notes.txt");
    }

    #[test]
    fn shared_attachment_ids_use_the_clicked_message_and_skip_archives() {
        let mut earlier = assistant("first", 1);
        earlier["attachments"] = json!([
            {"fileId":"shared","name":"old.png","mimeType":"image/png"},
            {"fileId":"elsewhere","name":"other.png","mimeType":"image/png"}
        ]);
        let user = json!({"role":"user","id":"last","text":"","sequence":2,"revision":1,
        "isGenerating":false,"hasDetails":false,"attachments":[
            {"fileId":"movie","name":"movie","mimeType":"video/mp4"},
            {"fileId":"shared","name":"new.png","mimeType":"image/png"},
            {"fileId":"archive","name":"a.zip","mimeType":"application/zip"}
        ]});
        let mut history = History::default();
        history.snapshot(page(vec![earlier, user], 0, None));
        let rows = timeline(&history, &Disclosure::default());
        let file = File::attachment(&history.turns[1].item.attachments[1]);
        let mut group = Group::new(file, "last:user", &rows, "session");
        assert_eq!(group.current().name, "new.png");
        assert_eq!(group.position().as_deref(), Some("2 of 2"));
        assert!(group.step(1));
        assert_eq!(group.current().name, "movie.mp4");
    }
}

#[cfg(test)]
mod local_images;
