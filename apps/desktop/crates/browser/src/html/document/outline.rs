use super::{elements, escape};
use gpui::SharedString;
use std::fmt::Write;

#[derive(Default)]
pub(super) struct Outline {
    html: String,
    line: String,
    block: Option<String>,
}

impl Outline {
    pub fn tag(&mut self, name: &str, start: bool) {
        if elements::block(name) {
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
        self.line.push_str(value);
    }

    fn flush(&mut self) {
        let tag = self.block.take();
        let name = tag.as_deref().unwrap_or("p");
        let text = self.line.trim();
        if !text.is_empty() {
            let _ = write!(self.html, "<{name}>");
            escape(
                &mut self.html,
                if name == "pre" { &self.line } else { text },
                false,
            );
            let _ = write!(self.html, "</{name}>");
        }
        self.line.clear();
    }

    pub fn finish(mut self) -> SharedString {
        self.flush();
        self.html.into()
    }
}
