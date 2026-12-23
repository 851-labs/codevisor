use crate::{
    api::Attachment,
    media::{ATTACHMENTS, attachment_id},
};
use markdown::{ParseOptions, mdast::Node, to_mdast};
use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

// A chunk is a list item. Keep atomic Markdown blocks together even if one
// block exceeds the target, and never split a document from its definitions.
const CHUNK_BYTES: usize = 8192;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Segment {
    Markdown(Range<usize>),
    File(usize),
    Pending(String),
}

#[derive(Default, Clone)]
pub(crate) struct Projection {
    pub parts: Vec<Segment>,
    // Attachment indices in reading order, including pictures inside Markdown.
    pub gallery: Vec<usize>,
    links: Vec<(Range<usize>, String)>,
}

impl Projection {
    // GPUI sends link clicks for linked images. Add destinations to the display
    // source only, preserving the original Markdown for copy and search.
    pub fn display(&self, range: &Range<usize>, text: &str) -> String {
        let mut result = String::with_capacity(text.len());
        let mut start = 0;
        for (image, id) in &self.links {
            if image.start < range.start || image.end > range.end {
                continue;
            }
            let from = image.start - range.start;
            let to = image.end - range.start;
            result.push_str(&text[start..from]);
            result.push('[');
            result.push_str(&text[from..to]);
            result.push_str("](");
            result.push_str(ATTACHMENTS);
            result.push_str(&desktop_core::segment(id));
            result.push(')');
            start = to;
        }
        result.push_str(&text[start..]);
        result
    }
}

pub(crate) fn project(text: &str, files: &[Attachment], streaming: bool) -> Projection {
    let mut layout = Layout {
        streaming,
        ..Layout::default()
    };
    for (index, file) in files.iter().enumerate() {
        layout.files.entry(&file.file_id).or_insert(index);
    }

    let chunk = !streaming && text.len() > CHUNK_BYTES;
    let links =
        (!files.is_empty() && text.contains(ATTACHMENTS)) || (streaming && text.contains("!["));
    if (links || chunk)
        && let Ok(root) = to_mdast(text, &ParseOptions::gfm())
    {
        layout.collect_definitions(&root);
        let independent = layout.definitions.is_empty() && !layout.has_footnotes;
        for block in root.children().into_iter().flatten() {
            if independent
                && chunk
                && let Some(pos) = block.position()
                && pos.start.offset > layout.start
                && pos.end.offset - layout.start > CHUNK_BYTES
            {
                layout.markdown(text, pos.start.offset);
            }
            if links {
                layout.references(text, block, independent, false);
            }
        }
    }
    layout.markdown(text, text.len());
    for (index, file) in files.iter().enumerate() {
        if layout.files[&file.file_id.as_str()] == index && !layout.referenced.contains(&index) {
            layout.card(index);
        }
    }
    layout.projection
}

#[derive(Default)]
struct Layout<'a> {
    streaming: bool,
    definitions: HashMap<String, String>,
    has_footnotes: bool,
    files: HashMap<&'a str, usize>,
    referenced: HashSet<usize>,
    projection: Projection,
    start: usize,
}

impl Layout<'_> {
    fn collect_definitions(&mut self, node: &Node) {
        match node {
            Node::Definition(definition) => {
                self.definitions
                    .entry(definition.identifier.clone())
                    .or_insert_with(|| definition.url.clone());
            }
            Node::FootnoteDefinition(_) => self.has_footnotes = true,
            _ => {}
        }
        for child in node.children().into_iter().flatten() {
            self.collect_definitions(child);
        }
    }

    fn references(&mut self, text: &str, node: &Node, can_split: bool, linked: bool) {
        let target = match node {
            Node::Image(image) => &image.url,
            Node::Link(link) => {
                // GFM also parses a bare URL in an unfinished link as an autolink.
                let Some(pos) = node.position() else { return };
                if !text[pos.start.offset..].starts_with('[')
                    || text[..pos.start.offset].ends_with("\\!")
                {
                    return;
                }
                &link.url
            }
            Node::ImageReference(reference) => {
                self.reference(&reference.identifier, node, !linked);
                return;
            }
            Node::LinkReference(reference) => {
                self.reference(&reference.identifier, node, false);
                for child in &reference.children {
                    self.references(text, child, false, true);
                }
                return;
            }
            _ => {
                let can_split = can_split && matches!(node, Node::Paragraph(_));
                for child in node.children().into_iter().flatten() {
                    self.references(text, child, can_split, linked);
                }
                return;
            }
        };
        let Some(index) = attachment_id(target).and_then(|id| self.files.get(id.as_str()).copied())
        else {
            if can_split
                && self.streaming
                && matches!(node, Node::Image(_))
                && let Some(crate::media::Link::File(path)) = crate::media::link(target)
                && let Some(position) = node.position()
            {
                let name = path.rsplit(['/', '\\']).next().unwrap_or("Image");
                self.markdown(text, position.start.offset);
                self.projection.parts.push(Segment::Pending(name.into()));
                self.start = position.end.offset;
                return;
            }
            // A linked image belongs to the enclosing link.
            for child in node.children().into_iter().flatten() {
                self.references(text, child, false, true);
            }
            return;
        };
        self.referenced.insert(index);
        if !can_split {
            if !linked
                && let Node::Image(_) = node
                && let Some(id) = attachment_id(target)
            {
                self.image_link(node, index, id);
            }
            return;
        }
        if matches!(node, Node::Link(_)) && crate::media::attachment_name(target).is_some() {
            return;
        }
        let Some(position) = node.position() else {
            return;
        };
        self.markdown(text, position.start.offset);
        self.card(index);
        self.start = position.end.offset;
    }

    fn reference(&mut self, id: &str, node: &Node, link: bool) {
        if let Some(target) = self.definitions.get(id)
            && let Some(file) = attachment_id(target)
            && let Some(index) = self.files.get(file.as_str())
        {
            self.referenced.insert(*index);
            if link {
                self.image_link(node, *index, file);
            }
        }
    }

    fn card(&mut self, index: usize) {
        self.projection.gallery.push(index);
        self.projection.parts.push(Segment::File(index));
    }

    fn image_link(&mut self, node: &Node, index: usize, id: String) {
        if let Some(pos) = node.position() {
            self.projection.gallery.push(index);
            self.projection
                .links
                .push((pos.start.offset..pos.end.offset, id));
        }
    }

    fn markdown(&mut self, text: &str, end: usize) {
        let source = &text[self.start..end];
        let start = end - source.trim_start_matches(['\n', '\r']).len();
        let trimmed_end = self.start + source.trim_end_matches(['\n', '\r']).len();
        if start < trimmed_end && !source.trim().is_empty() {
            self.projection
                .parts
                .push(Segment::Markdown(start..trimmed_end));
        }
        self.start = end;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image() -> Attachment {
        Attachment {
            file_id: "id".into(),
            name: "image.png".into(),
            kind: "image".into(),
            mime_type: "image/png".into(),
            size_bytes: 1,
        }
    }

    #[test]
    fn code_samples_do_not_consume_attachments_and_tables_keep_their_cells() {
        let link = "![shot](https://attachments.codevisor.invalid/id)";
        let code = format!("\x60{link}\x60\n\n> ~~~\n> {link}\n> ~~~\n\n    {link}");
        assert_eq!(
            project(&code, &[image()], false).parts,
            [Segment::Markdown(0..code.len()), Segment::File(0)]
        );
        let table = format!("| Screenshot |\n| -- |\n| {link} |");
        assert_eq!(
            project(&table, &[image()], false).parts,
            [Segment::Markdown(0..table.len())]
        );
    }

    #[test]
    fn repeated_images_keep_each_position_and_streaming_updates_can_finish_a_link() {
        let link = "![shot](https://attachments.codevisor.invalid/id)";
        let text = format!("{link}\n\n🦐\n\n{link}");
        let start = link.len() + 2;
        assert_eq!(
            project(&text, &[image()], true).parts,
            [
                Segment::File(0),
                Segment::Markdown(start..start + 4),
                Segment::File(0)
            ]
        );
        let partial = link.trim_end_matches(')');
        assert_eq!(
            project(partial, &[image()], true).parts,
            [Segment::Markdown(0..partial.len()), Segment::File(0)]
        );
    }

    #[test]
    fn reference_images_and_escaped_examples_do_not_produce_extra_cards() {
        let table = "| Preview |\n| --- |\n| ![Shot][shot] |\n\n[shot]: https://attachments.codevisor.invalid/id";
        let layout = project(table, &[image()], false);
        assert_eq!(layout.parts, [Segment::Markdown(0..table.len())]);
        let rendered = layout.display(&(0..table.len()), table);
        assert!(rendered.contains("| [![Shot][shot]](https://attachments.codevisor.invalid/id) |"));
        let linked = "[![Shot](https://attachments.codevisor.invalid/id)](https://example.org)";
        let layout = project(linked, &[image()], false);
        assert_eq!(layout.display(&(0..linked.len()), linked), linked);
        let escaped = r"Show \[Literal](https://attachments.codevisor.invalid/id) and \![Image](https://attachments.codevisor.invalid/id).";
        assert_eq!(
            project(escaped, &[image()], false).parts,
            [Segment::Markdown(0..escaped.len()), Segment::File(0)]
        );
    }

    #[test]
    fn local_image_uses_a_pending_card_only_while_streaming() {
        let text = "![Shot](</tmp/screen shot.png>)";
        assert_eq!(
            project(text, &[], true).parts,
            [Segment::Pending("screen shot.png".into())]
        );
        assert_eq!(
            project(text, &[], false).parts,
            [Segment::Markdown(0..text.len())]
        );
        let table = "| A |\n|---|\n|![Shot](./image.png)|";
        assert_eq!(
            project(table, &[], true).parts,
            [Segment::Markdown(0..table.len())]
        );
    }

    #[test]
    fn large_settled_documents_split_between_blocks_but_never_inside_a_fence() {
        let code = format!("~~~rust\n{}\n~~~", "🦐".repeat(3000));
        let text = format!("Start\n\n{code}\n\nEnd");
        let segments = project(&text, &[], false).parts;
        let chunks = segments
            .iter()
            .filter_map(|s| match s {
                Segment::Markdown(range) => Some(&text[range.clone()]),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(chunks, ["Start", &code, "End"]);
        let references = format!("[link][ref]\n\n{code}\n\n[ref]: https://example.com");
        assert_eq!(
            project(&references, &[], false).parts,
            [Segment::Markdown(0..references.len())]
        );
    }
}
