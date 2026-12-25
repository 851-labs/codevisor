use super::{elements, escape};
use gpui::SharedString;
use percent_encoding::percent_decode_str;
use std::{collections::HashMap, fmt::Write};

const SECTION_LIMIT: usize = 96;

#[derive(Default)]
pub(in crate::html) struct Sections {
    pub blocks: Vec<SharedString>,
    anchors: HashMap<String, usize>,
}

impl Sections {
    pub fn target(&self, href: &str) -> Option<usize> {
        let id = href.strip_prefix('#')?;
        let decoded = percent_decode_str(id).decode_utf8().ok()?;
        self.anchors
            .get(id)
            .or_else(|| self.anchors.get(decoded.as_ref()))
            .copied()
            .or_else(|| (decoded.is_empty() || decoded.eq_ignore_ascii_case("top")).then_some(0))
    }

    #[cfg(test)]
    pub fn html(&self) -> String {
        self.blocks.iter().map(|s| s.as_ref()).collect()
    }
}

#[derive(Default)]
pub(super) struct Outline {
    sections: Sections,
    html: String,
    line: String,
    block: Option<String>,
    link: bool,
}

impl Outline {
    pub fn tag(&mut self, name: &str, start: bool) {
        if name == "a" {
            self.end_link();
        } else if elements::block(name) {
            self.flush();
            if start {
                match name {
                    "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "pre" | "blockquote" => {
                        self.block = Some(name.to_string());
                    }
                    "li" => self.line.push_str("• "),
                    _ => {}
                }
            }
        } else if matches!(name, "td" | "th" | "button" | "img" | "b" | "strong") {
            self.line.push(' ');
        }
    }

    pub fn text(&mut self, value: &str) {
        escape(&mut self.line, value, false);
    }

    pub fn link(&mut self, href: &str) {
        self.line.push_str("<a href=\"");
        escape(&mut self.line, href, true);
        self.line.push_str("\">");
        self.link = true;
    }

    fn end_link(&mut self) {
        if std::mem::take(&mut self.link) {
            self.line.push_str("</a>");
        }
    }

    pub fn anchor(&mut self, id: &str) {
        if id.is_empty()
            || self.sections.blocks.len() >= SECTION_LIMIT
            || self.sections.anchors.contains_key(id)
        {
            return;
        }
        self.finish_section();
        self.sections
            .anchors
            .insert(id.into(), self.sections.blocks.len());
    }

    fn flush(&mut self) {
        self.end_link();
        let tag = self.block.take();
        let name = tag.as_deref().unwrap_or("p");
        let text = self.line.trim();
        if !text.is_empty() {
            let body = if name == "pre" { &self.line } else { text };
            let _ = write!(self.html, "<{name}>{body}</{name}>");
        }
        self.line.clear();
    }

    fn finish_section(&mut self) {
        if !self.html.is_empty() {
            self.sections
                .blocks
                .push(std::mem::take(&mut self.html).into());
        }
    }

    pub fn finish(mut self) -> Sections {
        self.flush();
        self.finish_section();
        let count = self.sections.blocks.len();
        self.sections.anchors.retain(|_, index| *index < count);
        self.sections
    }
}
