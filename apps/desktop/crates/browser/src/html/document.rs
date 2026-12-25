mod elements;
mod outline;

use super::links::Links;
use html5ever::tokenizer::{
    BufferQueue, EndTag, StartTag, Tag, Token, TokenSink, TokenSinkResult, Tokenizer,
    states::Rawtext,
};
use std::fmt::Write;

const MAX_BYTES: usize = 1_850_000;
const MAX_TAGS: usize = 24_000;
const MAX_ATTRIBUTES: usize = 256;
const CHUNK: usize = 1024;
const POLICY: &str = r#"<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off">"#;

pub(super) struct Document {
    pub html: String,
    pub outline: outline::Sections,
    pub links: Links,
}

impl Document {
    #[cfg(test)]
    pub fn build(source: &str) -> Option<Self> {
        Self::prepare(source, true)
    }

    pub fn prepare(source: &str, workspace: bool) -> Option<Self> {
        if source.len() > MAX_BYTES {
            return None;
        }
        let mut input = BufferQueue::default();
        let mut parser = Tokenizer::new(
            Body {
                workspace,
                ..Default::default()
            },
            Default::default(),
        );
        let mut remaining = source;
        while !remaining.is_empty() {
            let (chunk, rest) =
                remaining.split_at(remaining.floor_char_boundary(CHUNK.min(remaining.len())));
            remaining = rest;
            input.push_back(chunk.into());
            parser.sink.unfinished += chunk
                .bytes()
                .filter(|b| b.is_ascii_whitespace() || *b == b'=')
                .count();
            let _ = parser.feed(&mut input);
            if !parser.sink.supported() {
                return None;
            }
        }
        parser.end();
        let body = parser.sink;
        if !body.supported() {
            return None;
        }
        let mut html = String::with_capacity(POLICY.len() + body.html.len());
        html.push_str(POLICY);
        html.push_str(&body.html);
        (html.len() <= MAX_BYTES).then_some(Self {
            html,
            outline: body.outline.finish(),
            links: body.links,
        })
    }
}

enum Raw {
    Css,
    Hidden,
}

#[derive(Default)]
struct Body {
    html: String,
    links: Links,
    workspace: bool,
    outline: outline::Outline,
    raw: Option<Raw>,
    tags: usize,
    unfinished: usize,
    max_attributes: usize,
    pixels: u64,
}

impl Body {
    fn supported(&self) -> bool {
        self.tags <= MAX_TAGS
            && self.html.len() <= MAX_BYTES
            && self.unfinished <= CHUNK
            && self.max_attributes <= MAX_ATTRIBUTES
    }

    fn tag(&mut self, tag: Tag) -> TokenSinkResult<()> {
        self.tags += 1;
        self.max_attributes = self.max_attributes.max(tag.attrs.len());
        let name = tag.name.as_ref();
        if tag.kind == EndTag && self.raw.take().is_some() {
            if name == "style" {
                self.html.push_str("</style>");
            }
            return TokenSinkResult::Continue;
        }
        if tag.kind == StartTag {
            let raw = match name {
                "style" => {
                    self.html.push_str("<style>");
                    Some(Raw::Css)
                }
                "script" | "title" | "xmp" | "iframe" | "noembed" | "noframes" | "noscript"
                | "textarea" => Some(Raw::Hidden),
                _ => None,
            };
            if raw.is_some() {
                self.raw = raw;
                return TokenSinkResult::RawData(Rawtext);
            }
        }
        if !elements::allowed(name) {
            return TokenSinkResult::Continue;
        }
        self.outline.tag(name, tag.kind == StartTag);
        if tag.kind == EndTag {
            let _ = write!(self.html, "</{name}>");
        } else {
            let _ = write!(self.html, "<{name}");
            if name == "a"
                && !tag
                    .attrs
                    .iter()
                    .any(|a| matches!(a.name.local.as_ref(), "download" | "ping"))
                && let Some(attr) = tag.attrs.iter().find(|a| a.name.local.as_ref() == "href")
                && let Some(href) = self.links.prepare(&attr.value, self.workspace)
            {
                self.html.push_str(" href=\"");
                escape(&mut self.html, &href, true);
                self.html.push('"');
                self.outline.link(&href);
            }
            for attr in tag.attrs {
                let key = attr.name.local.as_ref();
                if elements::attribute(name, key, &attr.value, &mut self.pixels) {
                    if key == "id" || key == "name" {
                        self.outline.anchor(&attr.value);
                    }
                    let _ = write!(self.html, " {key}=\"");
                    escape(&mut self.html, &attr.value, true);
                    self.html.push('"');
                    if name == "img" && key == "alt" {
                        self.outline.text(&attr.value);
                    }
                }
            }
            if matches!(name, "button" | "input" | "select") {
                self.html.push_str(" disabled");
            }
            self.html.push('>');
        }
        TokenSinkResult::Continue
    }
}

impl TokenSink for Body {
    type Handle = ();

    fn process_token(&mut self, token: Token, _: u64) -> TokenSinkResult<()> {
        if matches!(token, Token::ParseError(_)) {
            self.unfinished += 1;
            return TokenSinkResult::Continue;
        }
        self.unfinished = 0;
        if self.supported() {
            match token {
                Token::TagToken(tag) => return self.tag(tag),
                Token::CharacterTokens(text) => match self.raw {
                    Some(Raw::Css) => self.html.push_str(&text.replace('<', "\\3c ")),
                    Some(_) => {}
                    None => {
                        escape(&mut self.html, &text, false);
                        self.outline.text(&text);
                    }
                },
                _ => {}
            }
        }
        TokenSinkResult::Continue
    }
}

fn escape(out: &mut String, text: &str, attribute: bool) {
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' if attribute => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
}

#[cfg(test)]
mod tests;
