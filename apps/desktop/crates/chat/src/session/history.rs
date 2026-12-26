use super::{Detail, HistoryPage, Message, same_message_id};

#[derive(PartialEq, Eq)]
struct Entry {
    id: Option<String>,
    text: String,
}

fn append(entries: &mut Vec<Entry>, id: Option<&str>, text: &str) {
    let text = text.trim();
    if !text.is_empty() && entries.last().is_none_or(|e| e.text != text) {
        entries.push(Entry {
            id: id.filter(|id| !id.is_empty()).map(str::to_owned),
            text: text.to_owned(),
        });
    }
}

fn prompts(session: &str, messages: &[Message]) -> Vec<Entry> {
    let mut entries = Vec::new();
    for m in messages.iter().filter(|m| {
        m.is_prompt()
            && m.belongs_to(session)
            && m.attribution.is_none()
            && m.text_resource
                .as_ref()
                .and_then(|resource| resource.fields.first())
                .is_none_or(|field| field.size_bytes <= m.text.encode_utf16().count() * 2)
    }) {
        append(&mut entries, m.message_id.as_deref(), &m.text);
    }
    entries
}

#[derive(Default)]
pub(crate) struct History {
    session: String,
    entries: Vec<Entry>,
    index: Option<usize>,
    tail_start: usize,
    tail_cursor: Option<String>,
    next: Option<String>,
}

impl History {
    pub fn reset_cursor(&mut self) {
        self.index = None;
    }

    pub fn update(&mut self, detail: &Detail, turn: Option<(&str, &str)>) -> bool {
        let session = &detail.session.id;
        let mut entries = prompts(session, detail.messages());
        if let Some((id, text)) = turn
            && !detail.echoed(id, None)
        {
            append(&mut entries, Some(id), text);
        }
        let same_session = self.session.eq_ignore_ascii_case(session);
        if same_session
            && self.tail_cursor == detail.next_before
            && self.entries[self.tail_start..] == entries
        {
            return false;
        }
        let index = self.index.filter(|_| same_session).and_then(|index| {
            let selected = &self.entries[index];
            if let Some(id) = &selected.id {
                return entries.iter().position(|e| {
                    e.id.as_deref()
                        .is_some_and(|other| same_message_id(id, other, detail.runner))
                        && e.text == selected.text
                });
            }
            let suffix = &self.entries[index..];
            entries
                .ends_with(suffix)
                .then(|| entries.len() - suffix.len())
        });
        *self = Self {
            index,
            session: session.clone(),
            entries,
            tail_cursor: detail.next_before.clone(),
            next: detail.next_before.clone(),
            tail_start: 0,
        };
        true
    }

    pub fn before(&self, current: &str) -> Option<&str> {
        if (self.index == Some(0) && self.entries[0].text == current)
            || (self.entries.is_empty() && current.is_empty())
        {
            self.next.as_deref()
        } else {
            None
        }
    }

    pub fn prepend(&mut self, page: HistoryPage) {
        let mut older = prompts(&self.session, &page.items);
        if older
            .last()
            .zip(self.entries.first())
            .is_some_and(|(a, b)| a.text == b.text)
        {
            older.pop();
        }
        self.tail_start += older.len();
        if let Some(index) = &mut self.index {
            *index += older.len();
        }
        older.append(&mut self.entries);
        self.entries = older;
        self.next = page
            .next_before
            .filter(|cursor| Some(cursor) != self.next.as_ref());
    }

    pub fn step(&mut self, current: &str, older: bool) -> Option<&str> {
        let mut index = match self.index {
            Some(index) if self.entries[index].text == current => index,
            _ if current.is_empty() => self.entries.len(),
            _ => {
                self.index = None;
                return None;
            }
        };
        if older {
            index = index.checked_sub(1)?;
        } else {
            if index == self.entries.len() {
                return None;
            }
            index += 1;
        }
        self.index = (index < self.entries.len()).then_some(index);
        Some(self.entries.get(index).map_or("", |entry| &entry.text))
    }
}

#[cfg(test)]
mod tests;
