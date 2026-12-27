use markdown::{
    ParseOptions,
    mdast::{Node, ReferenceKind},
};
use std::{borrow::Cow, ops::Range};

#[cfg(test)]
mod tests;

const EXTRA_PARSES: usize = 128;
const MAX_CAPTIONS: usize = 8192;

pub(super) fn ranges(source: &str) -> Vec<Range<usize>> {
    let mut captions = Captions {
        source,
        ranges: Vec::new(),
        extra: EXTRA_PARSES,
    };
    if let Some(root) = parse(source) {
        captions.visit(&root, 0, None);
    }
    captions.ranges
}

fn parse(source: &str) -> Option<Node> {
    std::panic::catch_unwind(|| markdown::to_mdast(source, &ParseOptions::gfm()))
        .ok()?
        .ok()
}

struct Captions<'a> {
    source: &'a str,
    ranges: Vec<Range<usize>>,
    extra: usize,
}

impl Captions<'_> {
    fn visit(&mut self, node: &Node, base: usize, mut cursor: Option<&mut usize>) {
        if self.ranges.len() >= MAX_CAPTIONS {
            return;
        }
        let Some(position) = node.position() else {
            return;
        };
        let span = base + position.start.offset..base + position.end.offset;
        let Some(raw) = self.source.get(span.clone()) else {
            return;
        };

        match node {
            Node::Link(_) | Node::LinkReference(_) => {
                self.exclude(cursor, &span);
                if raw.starts_with('[')
                    && let Some(children) = node.children()
                {
                    self.caption(children, span.start, base);
                }
            }
            Node::Image(_) | Node::ImageReference(_) => {
                self.exclude(cursor, &span);
                self.image(node, raw, span.start, base == 0);
            }
            Node::InlineCode(_) | Node::Break(_) => self.exclude(cursor, &span),
            _ => {
                for child in node.children().into_iter().flatten() {
                    self.visit(child, base, cursor.as_deref_mut());
                }
            }
        }
    }

    fn exclude(&mut self, cursor: Option<&mut usize>, span: &Range<usize>) {
        if let Some(start) = cursor {
            self.text(*start..span.start);
            *start = span.end;
        }
    }

    fn caption(&mut self, children: &[Node], opening: usize, base: usize) {
        let Some(last) = children.last().and_then(Node::position) else {
            return;
        };
        let mut cursor = opening + 1;
        for child in children {
            self.visit(child, base, Some(&mut cursor));
        }
        self.text(cursor..base + last.end.offset);
    }

    fn image(&mut self, node: &Node, raw: &str, start: usize, can_parse: bool) {
        let Some(link) = raw.strip_prefix('!') else {
            return;
        };
        if let Some((plain, _)) = link.strip_prefix('[').and_then(|s| s.split_once(']'))
            && plain.chars().all(|ch| ch == ' ' || ch.is_alphanumeric())
        {
            self.text(start + 2..start + 2 + plain.len());
        } else if can_parse && self.extra > 0 {
            self.extra -= 1;
            if let Some(children) = image_children(node, link) {
                self.caption(&children, start + 1, start + 1);
            }
        }
    }

    fn text(&mut self, span: Range<usize>) {
        let Some(raw) = self.source.get(span.clone()) else {
            return;
        };
        let mut start = span.start;
        let mut bytes = raw.bytes().enumerate().peekable();
        while let Some((index, byte)) = bytes.next() {
            if byte == b'\\'
                && bytes
                    .next_if(|(_, next)| next.is_ascii_punctuation())
                    .is_some()
            {
                let end = span.start + index;
                if start < end {
                    if self.ranges.len() == MAX_CAPTIONS {
                        return;
                    }
                    self.ranges.push(start..end);
                }
                start = end + 2;
            }
        }
        if start < span.end && self.ranges.len() < MAX_CAPTIONS {
            self.ranges.push(start..span.end);
        }
    }
}

fn image_children(node: &Node, link: &str) -> Option<Vec<Node>> {
    let link = match node {
        Node::ImageReference(image) => match image.reference_kind {
            ReferenceKind::Shortcut => Cow::Owned(format!("{link}()")),
            _ => Cow::Owned(format!("{}]()", link.rsplit_once("][")?.0)),
        },
        _ => Cow::Borrowed(link),
    };
    let mut paragraph = parse(&link)?.children_mut()?.pop()?;
    let Node::Link(parsed) = paragraph.children_mut()?.pop()? else {
        return None;
    };
    let position = parsed.position?;
    (position.start.offset == 0 && position.end.offset == link.len()).then_some(parsed.children)
}
