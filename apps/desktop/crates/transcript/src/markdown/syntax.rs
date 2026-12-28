#[cfg(all(test, feature = "ui-frames"))]
mod frame_tests;
#[cfg(test)]
mod tests;

use super::{Document, Documents, MessageStyle, Row, TranscriptPane, copy_button};
use desktop_media::document::code::Header;
use desktop_syntax::{BOLD, FOREGROUND, ITALIC, Span};
use gpui::{
    AppContext, Context, FontStyle, FontWeight, HighlightStyle, IntoElement, SharedString, Styled,
    Task, canvas, rgb,
};
use gpui_base::text::{CodeBlock, TextView};
use gpui_component::ActiveTheme;
use std::{
    cell::Cell,
    ops::Range,
    rc::Rc,
    sync::{Arc, Mutex},
    time::Duration,
};

const MAX_BLOCKS: usize = 16;
const MAX_LABEL_BYTES: usize = 128;
const MAX_CODE_BYTES: usize = 64 * 1024;
const MAX_SPANS: usize = 4096;
const STREAM_DELAY: Duration = Duration::from_millis(120);
const RGB: u32 = 0x00ff_ffff;

type Styles = Vec<(Range<usize>, HighlightStyle)>;
type Highlighter = Arc<dyn Fn(&CodeBlock) -> Styles + Send + Sync>;

#[derive(Default)]
pub(super) struct Syntax {
    collecting: Option<Arc<Mutex<Batch>>>,
    pending: Option<Pending>,
    palette: Option<Palette>,
}

#[derive(Default)]
struct Batch {
    visited: usize,
    bytes: usize,
    blocks: Vec<Snippet>,
}

#[derive(Clone, PartialEq)]
struct Snippet {
    start: Option<usize>,
    label: SharedString,
    code: SharedString,
}

struct Pending {
    blocks: Arc<[Snippet]>,
    _task: Task<()>,
}

struct Highlighted {
    snippet: Snippet,
    spans: Option<Arc<[Span]>>,
}

struct Palette {
    blocks: Arc<[Highlighted]>,
    dark: bool,
    highlighter: Highlighter,
    painted: Rc<Cell<bool>>,
}

impl Document {
    pub(super) fn code_blocks(
        &mut self,
        row: &Row,
        style: MessageStyle,
        cx: &Context<TranscriptPane>,
    ) -> (TextView, Option<impl IntoElement + use<>>) {
        let view = TextView::new(&self.state);
        let view = self.syntax.apply(view, cx.theme().is_dark());
        let collecting = self.syntax.collecting.clone();
        let view = view.code_block_actions(move |block, window, cx| {
            let code = block.code();
            if style.is_user() {
                return copy_button(code, cx).into_any_element();
            }
            let language = block.lang();
            if let Some(batch) = &collecting
                && let Some(label) = &language
            {
                batch.lock().unwrap().record(block, label, &code);
            }
            let header = Header::new(code, language);
            if style == MessageStyle::Plain {
                header
                    .track_block(block.span.map(|s| s.start), window, cx)
                    .into_any_element()
            } else {
                header.into_any_element()
            }
        });
        (view, self.syntax.paint_marker(row, cx))
    }
}

impl Syntax {
    pub(super) fn changed(&mut self, style: MessageStyle, source: &str) {
        if style.is_user()
            || source.len() > desktop_syntax::MAX_BYTES
            || !(source.contains("```") || source.contains("~~~"))
        {
            *self = Self::default();
            return;
        }
        self.collecting = Some(Arc::default());
    }

    fn apply(&mut self, view: TextView, dark: bool) -> TextView {
        let Some(palette) = &mut self.palette else {
            return view;
        };
        if palette.dark != dark {
            *palette = Palette::new(palette.blocks.clone(), dark);
        }
        view.shared_code_block_highlighter(palette.highlighter.clone())
    }

    fn paint_marker(
        &self,
        row: &Row,
        cx: &Context<TranscriptPane>,
    ) -> Option<impl IntoElement + use<>> {
        let painted = self
            .palette
            .as_ref()
            .filter(|palette| !palette.painted.get())
            .map(|palette| palette.painted.clone());
        if self.collecting.is_none() && painted.is_none() {
            return None;
        }
        let batch = self.collecting.clone();
        let pane = cx.weak_entity();
        let id = row.id.clone();
        let streaming = row.turn.item.is_generating;
        Some(
            canvas(
                |_, _, _| (),
                move |_, _, _, cx| {
                    if let Some(painted) = painted {
                        painted.set(true);
                    }
                    if let Some(batch) = batch {
                        cx.defer(move |cx| {
                            let _ = pane.update(cx, |pane, cx| {
                                pane.documents.schedule(id, batch, streaming, cx);
                            });
                        });
                    }
                },
            )
            .absolute()
            .inset_0(),
        )
    }

    fn collect(&mut self, batch: &Arc<Mutex<Batch>>) -> Option<Arc<[Snippet]>> {
        if !Arc::ptr_eq(self.collecting.as_ref()?, batch) {
            return None;
        }
        self.collecting = None;
        let blocks = std::mem::take(&mut batch.lock().unwrap().blocks);
        if self
            .pending
            .as_ref()
            .is_some_and(|pending| pending.blocks.as_ref() == blocks)
        {
            return None;
        }
        self.pending = None;
        if blocks.is_empty() {
            self.palette = None;
            return None;
        }
        if self.palette.as_ref().is_some_and(|palette| {
            palette
                .blocks
                .iter()
                .map(|block| &block.snippet)
                .eq(&blocks)
        }) {
            return None;
        }
        Some(blocks.into())
    }

    fn complete(
        &mut self,
        request: &Arc<[Snippet]>,
        blocks: Arc<[Highlighted]>,
        dark: bool,
    ) -> bool {
        if !self
            .pending
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(&active.blocks, request))
        {
            return false;
        }
        self.pending = None;
        self.palette = Some(Palette::new(blocks, dark));
        true
    }
}

impl Documents {
    #[cfg(feature = "ui-frames")]
    pub(crate) fn syntax_ready(&self, row: &Row, cx: &gpui::App) -> bool {
        use crate::{Kind, model::Content};
        match &row.kind {
            Kind::Plan | Kind::Fragment(..) => {}
            Kind::Block(key) if matches!(&row.turn.blocks[key].content, Content::Text(_)) => {}
            _ => return true,
        }
        let Some(doc) = self.cache.get(&row.id) else {
            return false;
        };
        let state = doc.state.read(cx);
        let rendered = state.rendered_text();
        let text = row.text().unwrap_or_default();
        let current =
            rendered.source() == text || rendered.source() == super::markdown_source(row, text);
        let syntax = &doc.syntax;
        current
            && !state.is_parsing()
            && doc.turn.ptr_eq(&Arc::downgrade(&row.turn))
            && doc.rendered.as_ref() == Some(&rendered)
            && syntax.collecting.is_none()
            && syntax.pending.is_none()
            && syntax
                .palette
                .as_ref()
                .is_none_or(|palette| palette.dark == cx.theme().is_dark() && palette.painted.get())
    }

    fn schedule(
        &mut self,
        id: String,
        batch: Arc<Mutex<Batch>>,
        streaming: bool,
        cx: &mut Context<TranscriptPane>,
    ) {
        let Some(doc) = self.cache.get_mut(&id) else {
            return;
        };
        let Some(blocks) = doc.syntax.collect(&batch) else {
            return;
        };
        let previous = doc
            .syntax
            .palette
            .as_ref()
            .map(|palette| palette.blocks.clone())
            .unwrap_or_default();
        let lock = self.syntax_lock.clone();
        let queued = Arc::downgrade(&blocks);
        let task = cx.spawn(async move |pane, cx| {
            if streaming {
                cx.background_executor().timer(STREAM_DELAY).await;
            }
            let guard = lock.lock_owned().await;
            let Some(request) = queued.upgrade() else {
                return;
            };
            let (request, result) = cx
                .background_spawn(async move {
                    let _guard = guard;
                    let result = highlight(&request, &previous);
                    (request, result)
                })
                .await;
            let _ = pane.update(cx, |pane, cx| {
                if let Some(doc) = pane.documents.cache.get_mut(&id)
                    && doc.syntax.complete(&request, result, cx.theme().is_dark())
                {
                    doc.state
                        .update(cx, |state, cx| state.invalidate_inline_layout(cx));
                }
            });
        });
        doc.syntax.pending = Some(Pending {
            blocks,
            _task: task,
        });
    }
}

impl Batch {
    fn record(&mut self, block: &CodeBlock, label: &SharedString, code: &SharedString) {
        if self.visited == MAX_BLOCKS {
            return;
        }
        self.visited += 1;
        if code.is_empty()
            || code.len() > MAX_CODE_BYTES - self.bytes
            || label.len() > MAX_LABEL_BYTES
            || !desktop_syntax::supports_code(label)
        {
            return;
        }
        let snippet = Snippet {
            start: block.span.map(|span| span.start),
            label: label.clone(),
            code: code.clone(),
        };
        if !self.blocks.contains(&snippet) {
            self.bytes += code.len();
            self.blocks.push(snippet);
        }
    }
}

fn highlight(snippets: &[Snippet], previous: &[Highlighted]) -> Arc<[Highlighted]> {
    let mut blocks: Vec<Highlighted> = Vec::with_capacity(snippets.len());
    let mut remaining = MAX_SPANS;
    for snippet in snippets {
        let spans = blocks
            .iter()
            .chain(previous)
            .find(|block| {
                block.snippet.label == snippet.label && block.snippet.code == snippet.code
            })
            .and_then(|block| block.spans.clone())
            .or_else(|| {
                (remaining > 0).then(|| {
                    desktop_syntax::highlight_code(&snippet.label, &snippet.code)
                        .unwrap_or_default()
                        .into()
                })
            })
            .filter(|spans| spans.len() <= remaining);
        if let Some(spans) = &spans {
            remaining -= spans.len();
        }
        blocks.push(Highlighted {
            snippet: snippet.clone(),
            spans,
        });
    }
    blocks.into()
}

impl Palette {
    fn new(blocks: Arc<[Highlighted]>, dark: bool) -> Self {
        let entries = blocks.clone();
        Self {
            blocks,
            dark,
            highlighter: Arc::new(move |block| styles(&entries, block, dark)),
            painted: Rc::new(Cell::new(false)),
        }
    }
}

fn styles(entries: &[Highlighted], block: &CodeBlock, dark: bool) -> Styles {
    let Some(label) = block.lang() else {
        return Vec::new();
    };
    let code = block.code();
    let start = block.span.map(|span| span.start);
    let spans = entries
        .iter()
        .find(|entry| {
            entry.snippet.start == start
                && entry.snippet.label == label
                && entry.snippet.code == code
        })
        .and_then(|entry| entry.spans.as_deref())
        .unwrap_or_default();
    spans
        .iter()
        .filter_map(|span| {
            let paint = if dark { span.dark } else { span.light };
            let style = token_style(paint)?;
            Some((span.range.clone(), style))
        })
        .collect()
}

fn token_style(paint: u32) -> Option<HighlightStyle> {
    if paint & (FOREGROUND | BOLD | ITALIC) == 0 {
        return None;
    }
    Some(HighlightStyle {
        color: (paint & FOREGROUND != 0).then(|| rgb(paint & RGB).into()),
        font_weight: (paint & BOLD != 0).then_some(FontWeight::BOLD),
        font_style: (paint & ITALIC != 0).then_some(FontStyle::Italic),
        ..Default::default()
    })
}
