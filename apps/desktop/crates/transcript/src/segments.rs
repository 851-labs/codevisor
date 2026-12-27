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

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Break {
    Paragraph,
    List,
}

#[derive(Default, Clone)]
pub(crate) struct Projection {
    pub parts: Vec<Segment>,
    breaks: Vec<(usize, Break)>,
    gallery: Vec<GalleryItem>,
    pub files: Vec<File>,
    links: Vec<(Range<usize>, ImageLink)>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum GalleryItem {
    File(usize),
    Local { path: String, line: Option<u32> },
}

#[derive(Clone, Copy)]
enum ImageLink {
    Preview(usize),
    Explicit,
}

impl Projection {
    pub fn break_before(&self, start: usize) -> Option<Break> {
        self.breaks
            .binary_search_by_key(&start, |&(offset, _)| offset)
            .ok()
            .map(|index| self.breaks[index].1)
    }

    pub fn gallery(&self, session: &str) -> impl Iterator<Item = File> {
        self.gallery.iter().filter_map(move |item| match item {
            GalleryItem::File(index) => self.files.get(*index).cloned(),
            GalleryItem::Local { path, line } => {
                File::session_path(session, path, *line).filter(File::is_image)
            }
        })
    }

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
    project_blocks(text, files, streaming, false)
}

pub(crate) fn answer(text: &str, files: &[Attachment], streaming: bool) -> Projection {
    let lists = !streaming && text.lines().skip(1).any(list_marker);
    project_blocks(text, files, streaming, lists)
}

fn list_marker(line: &str) -> bool {
    let line = line.trim_start();
    let rest = line.strip_prefix(['-', '+', '*']).or_else(|| {
        let digits = line.trim_start_matches(|ch: char| ch.is_ascii_digit());
        digits.strip_prefix(['.', ')'])
    });
    rest.is_some_and(|s| s.starts_with([' ', '\t']))
}

fn project_blocks(text: &str, files: &[Attachment], streaming: bool, lists: bool) -> Projection {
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
    if (links || chunk || lists)
        && let Ok(root) = to_mdast(text, &ParseOptions::gfm())
    {
        layout.collect_definitions(&root);
        let independent = layout.definitions.is_empty() && !layout.has_footnotes;
        let mut after_paragraph = false;
        for block in root.children().into_iter().flatten() {
            let list = lists && after_paragraph && matches!(block, Node::List(_));
            if independent
                && let Some(pos) = block.position()
                && pos.start.offset > layout.start
                && (list || (chunk && pos.end.offset - layout.start > CHUNK_BYTES))
            {
                layout.markdown(text, pos.start.offset);
                if matches!(layout.projection.parts.last(), Some(Segment::Markdown(_))) {
                    let kind = if list { Break::List } else { Break::Paragraph };
                    layout.projection.breaks.push((pos.start.offset, kind));
                }
            }
            after_paragraph = matches!(block, Node::Paragraph(_));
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
    images: HashMap<String, ImageLink>,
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
                } else if let Some(link) = self.explicit_link(target) {
                    self.image_link(node, link);
                }
                return;
            }
            for child in node.children().into_iter().flatten() {
                self.references(text, child, false, true);
            }
            return;
        };
        if !can_split || matches!(node, Node::Link(_)) && attachment_name(target).is_some() {
            self.projection.gallery.push(GalleryItem::File(index));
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
        let image = matches!(node, Node::ImageReference(_));
        let link = if let Some(link) = self.images.get(id).filter(|_| image) {
            *link
        } else {
            let link = match self.resolve(&target, image) {
                Some(index) => ImageLink::Preview(index),
                None if wrap => {
                    let Some(link) = self.explicit_link(&target) else {
                        return;
                    };
                    link
                }
                None => return,
            };
            if image {
                self.images.insert(id.to_owned(), link);
            }
            link
        };
        if let ImageLink::Preview(index) = link {
            self.projection.gallery.push(GalleryItem::File(index));
        }
        if wrap {
            self.image_link(node, link);
        }
    }

    fn card(&mut self, index: usize, label: Option<Arc<str>>) {
        self.projection.gallery.push(GalleryItem::File(index));
        self.projection.parts.push(Segment::File(index, label));
    }

    fn explicit_link(&mut self, target: &str) -> Option<ImageLink> {
        let link = link(target)?;
        if !self.streaming
            && let Link::File { path, line } = link
        {
            self.projection
                .gallery
                .push(GalleryItem::Local { path, line });
        }
        Some(ImageLink::Explicit)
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
mod tests;
