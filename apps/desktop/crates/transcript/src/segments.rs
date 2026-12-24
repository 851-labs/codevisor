use crate::{
    api::Attachment,
    media::{ATTACHMENTS, File, Link, attachment_id, attachment_name, fragment_line, link},
    pictures::Source,
};
use markdown::{ParseOptions, mdast::Node, to_mdast};
use std::{
    collections::{HashMap, HashSet},
    ops::Range,
    sync::Arc,
};

const EMBEDDED: &str = "codevisor-embedded:";
const CHUNK_BYTES: usize = 8192;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Segment {
    Markdown(Range<usize>),
    File(usize, Option<Arc<str>>),
    Pending(String),
}

#[derive(Default, Clone)]
pub(crate) struct Projection {
    pub parts: Vec<Segment>,
    pub gallery: Vec<usize>,
    pub files: Vec<File>,
    links: Vec<(Range<usize>, ImageLink)>,
}

#[derive(Clone)]
enum ImageLink {
    Preview(usize),
    Explicit,
}

impl Projection {
    pub fn embedded(&self, target: &str) -> Option<&File> {
        let index = target.strip_prefix(EMBEDDED)?.parse::<usize>().ok()?;
        self.files
            .get(index)
            .filter(|file| matches!(file.source, Source::Inline(_)))
    }

    pub fn display(&self, range: &Range<usize>, text: &str) -> String {
        let mut result = String::with_capacity(text.len());
        let mut start = 0;
        for (image, link) in &self.links {
            if image.start < range.start || image.end > range.end {
                continue;
            }
            let from = image.start - range.start;
            let to = image.end - range.start;
            result.push_str(&text[start..from]);
            let source = &text[from..to];
            match link {
                ImageLink::Preview(index) => {
                    result.push('[');
                    result.push_str(source);
                    result.push_str("](");
                    match &self.files[*index].source {
                        Source::File(id) => {
                            result.push_str(ATTACHMENTS);
                            result.push_str(&desktop_core::segment(id));
                            if let Some(line) = self.files[*index].line {
                                result.push_str(&format!("#L{line}"));
                            }
                        }
                        _ => {
                            result.push_str(EMBEDDED);
                            result.push_str(&index.to_string());
                        }
                    }
                    result.push(')');
                }
                ImageLink::Explicit => {
                    if let Some(target) = source.strip_prefix("![]") {
                        result.push_str("[Image]");
                        result.push_str(target);
                    } else {
                        result.push_str(source.strip_prefix('!').unwrap_or(source));
                    }
                }
            }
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
        layout.projection.files.push(File::attachment(file));
        layout.saved.entry(&file.file_id).or_insert(index);
    }

    let chunk = !streaming && text.len() > CHUNK_BYTES;
    let links = (!files.is_empty() && text.contains(ATTACHMENTS)) || text.contains("![");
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
        if layout.saved[&file.file_id.as_str()] == index && !layout.referenced.contains(&index) {
            layout.card(index, None);
        }
    }
    layout.projection
}

#[derive(Default)]
struct Layout<'a> {
    streaming: bool,
    definitions: HashMap<String, Arc<str>>,
    images: HashMap<String, usize>,
    has_footnotes: bool,
    saved: HashMap<&'a str, usize>,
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
                    .or_insert_with(|| definition.url.as_str().into());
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
        let Some(index) = self.resolve(target, matches!(node, Node::Image(_))) else {
            if !linked && matches!(node, Node::Image(_)) {
                if can_split
                    && self.streaming
                    && let Some(Link::File { path, .. }) = link(target)
                    && let Some(position) = node.position()
                {
                    let name = path.rsplit(['/', '\\']).next().unwrap_or("Image");
                    self.markdown(text, position.start.offset);
                    self.projection.parts.push(Segment::Pending(name.into()));
                    self.start = position.end.offset;
                } else {
                    self.explicit_link(node, target);
                }
                return;
            }
            for child in node.children().into_iter().flatten() {
                self.references(text, child, false, true);
            }
            return;
        };
        if !can_split || matches!(node, Node::Link(_)) && attachment_name(target).is_some() {
            self.projection.gallery.push(index);
            if !linked && matches!(node, Node::Image(_)) {
                self.image_link(node, ImageLink::Preview(index));
            }
            return;
        }
        let Some(position) = node.position() else {
            return;
        };
        self.markdown(text, position.start.offset);
        let label = match node {
            Node::Image(image) => image.alt.clone(),
            _ => node.to_string(),
        };
        self.card(index, (!label.is_empty()).then(|| label.into()));
        self.start = position.end.offset;
    }

    fn resolve(&mut self, target: &str, image: bool) -> Option<usize> {
        if let Some(id) = attachment_id(target)
            && let Some(index) = self.saved.get(id.as_str())
        {
            self.referenced.insert(*index);
            let Some(line) = fragment_line(target) else {
                return Some(*index);
            };
            let mut file = self.projection.files[*index].clone();
            file.line = Some(line);
            return Some(self.insert(file));
        }
        if !image {
            return None;
        }
        let source = Source::markdown(target)?;
        let mut file = match source {
            Source::Inline(uri) => File::inline(uri),
            Source::File(_) => File::named(
                source,
                attachment_name(target).unwrap_or_else(|| "Image.png".into()),
            ),
            Source::Path { .. } | Source::Device(_) => return None,
        };
        file.visual()?;
        file.line = fragment_line(target);
        Some(self.insert(file))
    }

    fn insert(&mut self, file: File) -> usize {
        let index = self.projection.files.len();
        self.projection.files.push(file);
        index
    }

    fn reference(&mut self, id: &str, node: &Node, wrap: bool) {
        let Some(target) = self.definitions.get(id).cloned() else {
            return;
        };
        let index = if matches!(node, Node::ImageReference(_)) {
            self.images.get(id).copied().or_else(|| {
                let index = self.resolve(&target, true)?;
                self.images.insert(id.to_owned(), index);
                Some(index)
            })
        } else {
            self.resolve(&target, false)
        };
        if let Some(index) = index {
            self.projection.gallery.push(index);
            if wrap {
                self.image_link(node, ImageLink::Preview(index));
            }
        } else if wrap {
            self.explicit_link(node, &target);
        }
    }

    fn card(&mut self, index: usize, label: Option<Arc<str>>) {
        self.projection.gallery.push(index);
        self.projection.parts.push(Segment::File(index, label));
    }

    fn explicit_link(&mut self, node: &Node, target: &str) {
        if link(target).is_some() {
            self.image_link(node, ImageLink::Explicit);
        }
    }

    fn image_link(&mut self, node: &Node, link: ImageLink) {
        if let Some(pos) = node.position() {
            self.projection
                .links
                .push((pos.start.offset..pos.end.offset, link));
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
            [Segment::Markdown(0..code.len()), Segment::File(0, None)]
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
                Segment::File(0, Some("shot".into())),
                Segment::Markdown(start..start + 4),
                Segment::File(0, Some("shot".into()))
            ]
        );
        let partial = link.trim_end_matches(')');
        assert_eq!(
            project(partial, &[image()], true).parts,
            [Segment::Markdown(0..partial.len()), Segment::File(0, None)]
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
            [Segment::Markdown(0..escaped.len()), Segment::File(0, None)]
        );
    }

    #[test]
    fn captions_belong_to_each_occurrence_and_named_links_stay_in_the_paragraph() {
        let text = "[**Watch** the clip](https://attachments.codevisor.invalid/id)

![](https://attachments.codevisor.invalid/id)";
        let file = Attachment {
            name: "clip.mp4".into(),
            mime_type: "video/mp4".into(),
            kind: "file".into(),
            ..image()
        };
        let files = [file];
        assert_eq!(
            project(text, &files, false).parts,
            [
                Segment::File(0, Some("Watch the clip".into())),
                Segment::File(0, None),
            ]
        );
        let link = "See [recording](https://attachments.codevisor.invalid/id?name=clip.mp4) here.";
        let projection = project(link, &files, false);
        assert_eq!(projection.parts, [Segment::Markdown(0..link.len())]);
        assert_eq!(projection.gallery, [0]);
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
    fn repeated_reference_images_share_one_embedded_source() {
        let text = "![first][icon] ![second][icon]\n\n[icon]: data:image/svg+xml;base64,PHN2Zy8+";
        let layout = project(text, &[image()], false);
        assert_eq!(layout.files.len(), 2);
        assert_eq!(layout.gallery, [1, 1, 0]);
        assert!(layout.embedded("codevisor-embedded:0").is_none());
        assert_eq!(
            layout.embedded("codevisor-embedded:1").unwrap().name,
            "Image.svg"
        );
        assert_eq!(
            layout
                .display(&(0..text.len()), text)
                .matches("codevisor-embedded:1")
                .count(),
            2
        );
    }

    #[test]
    fn named_image_links_keep_anchors_even_without_manifest_metadata() {
        let text = "![View](https://attachments.codevisor.invalid/scan?name=source.svg#L31)";
        let layout = project(text, &[], false);
        assert_eq!(layout.files[layout.gallery[0]].line, Some(31));
    }

    #[test]
    fn embedded_images_and_named_attachments_without_manifest_data_join_the_gallery() {
        let text = "![Drawing](data:image/svg+xml;base64,PHN2Zy8+)\n\n![Plot](https://attachments.codevisor.invalid/x?name=chart.png)";
        let layout = project(text, &[], false);
        assert_eq!(layout.gallery, [0, 1]);
        assert_eq!(
            layout.parts,
            [
                Segment::File(0, Some("Drawing".into())),
                Segment::File(1, Some("Plot".into())),
            ]
        );
    }

    #[test]
    fn external_images_become_explicit_links_without_changing_code_or_tables() {
        let text = "![Plot](https://example.org/plot.png)\n\n`![Plot](https://example.org/plot.png)`\n\n| A |\n|---|\n| ![Cat][cat] |\n\n[cat]: http://example.org/cat.jpg";
        let layout = project(text, &[], false);
        assert_eq!(
            layout.display(&(0..text.len()), text),
            "[Plot](https://example.org/plot.png)\n\n`![Plot](https://example.org/plot.png)`\n\n| A |\n|---|\n| [Cat][cat] |\n\n[cat]: http://example.org/cat.jpg"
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
