use super::Bubble;
use crate::{
    markdown::parse,
    segments::{Projection, Segment},
};
use ::markdown::mdast::Node;
use std::{collections::HashSet, ops::Range};

impl Bubble {
    pub(crate) fn split(&mut self, source: &str, projection: &mut Projection) {
        let mut files = HashSet::new();
        for segment in std::mem::take(&mut projection.parts) {
            match segment {
                Segment::Markdown(range) => {
                    self.split_markdown(source, range, &mut projection.parts)
                }
                Segment::File(index, _) if !files.insert(&projection.files[index].source) => {}
                other => projection.parts.push(other),
            }
        }
    }

    fn split_markdown(&mut self, text: &str, range: Range<usize>, parts: &mut Vec<Segment>) {
        let Some(root) = parse(&text[range.clone()]) else {
            parts.push(Segment::Markdown(range));
            return;
        };
        let nodes = root.children().into_iter().flatten();
        if nodes
            .clone()
            .any(|node| matches!(node, Node::Definition(_) | Node::FootnoteDefinition(_)))
        {
            parts.push(Segment::Markdown(range));
            return;
        }
        let mut start = range.start;
        for node in nodes {
            let block = matches!(node, Node::Code(_) | Node::Table(_));
            if !block && !matches!(node, Node::Blockquote(_)) {
                continue;
            }
            let Some(position) = node.position() else {
                continue;
            };
            let span = range.start + position.start.offset..range.start + position.end.offset;
            if span.start < start || span.end > range.end || text.get(span.clone()).is_none() {
                continue;
            }
            append(parts, text, start..span.start);
            if block {
                self.blocks.push(span.clone());
            }
            start = span.end;
            parts.push(Segment::Markdown(span));
        }
        append(parts, text, start..range.end);
    }
}

fn append(parts: &mut Vec<Segment>, text: &str, range: Range<usize>) {
    let source = &text[range.clone()];
    if source.trim().is_empty() {
        return;
    }
    let start = range.end - source.trim_start_matches(['\r', '\n']).len();
    let end = range.start + source.trim_end_matches(['\r', '\n']).len();
    parts.push(Segment::Markdown(start..end));
}
