use crate::{media::File, model::History, pictures::Source};
use std::collections::HashSet;

pub(crate) struct Group {
    files: Vec<File>,
    index: usize,
}

impl Group {
    pub fn new(current: File, history: &History) -> Self {
        if let Source::File(id) = &current.source {
            for turn in &history.turns {
                let attachments = &turn.item.attachments;
                if !attachments.iter().any(|a| a.file_id == *id) {
                    continue;
                }
                let mut seen = HashSet::new();
                let mut files = Vec::new();
                let append = |index: usize| {
                    let attachment = &attachments[index];
                    if !seen.insert(&attachment.file_id) {
                        return;
                    }
                    let file = File::attachment(attachment);
                    if file.previewable() {
                        files.push(file);
                    }
                };
                if turn.item.role == "user" {
                    (0..attachments.len()).for_each(append);
                } else {
                    turn.projection().gallery.iter().copied().for_each(append);
                }
                if let Some(index) = files.iter().position(|file| file.source == current.source) {
                    return Self { files, index };
                }
            }
        }
        Self {
            files: vec![current],
            index: 0,
        }
    }

    pub fn index(&self) -> usize {
        self.index
    }

    pub fn current(&self) -> &File {
        &self.files[self.index]
    }

    pub fn position(&self) -> Option<String> {
        (self.files.len() > 1).then(|| format!("{} of {}", self.index + 1, self.files.len()))
    }

    pub fn step(&mut self, delta: isize) -> bool {
        if self.files.len() < 2 {
            return false;
        }
        self.index = (self.index as isize + delta).rem_euclid(self.files.len() as isize) as usize;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{assistant, page};
    use serde_json::json;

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
        let mut group = Group::new(file, &history);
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
        let mut group = Group::new(
            File::attachment(&history.turns[0].item.attachments[0]),
            &history,
        );
        assert_eq!(group.position().as_deref(), Some("2 of 2"));
        group.step(1);
        assert_eq!(group.current().name, "art.png");
        group.step(-1);
        assert_eq!(group.current().name, "notes.txt");
    }
}
