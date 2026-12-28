mod links;
mod paint;
#[cfg(test)]
mod tests;

use super::{Source, language};
use desktop_syntax::MAX_BYTES as PARSE_LIMIT;
use gpui::{AppContext, Context, Pixels, Size, Task};
use gpui_component::input::{InputEditsEvent, Rope};
use paint::{Highlights, Layers};
use std::{
    future::Future,
    sync::{Arc, Weak},
    time::Duration,
};
use tokio::sync::Mutex;

const INLINE_LIMIT: usize = 4096;
const DEBOUNCE: Duration = Duration::from_millis(100);

#[derive(Default)]
pub(super) struct Syntax {
    progress: Progress,
    scan_lock: Arc<Mutex<()>>,
    highlights: Highlights,
    layers: Option<Layers>,
}

#[derive(Default)]
enum Progress {
    Scanning {
        request: Arc<Request>,
        _task: Task<()>,
    },
    #[default]
    AwaitingRender,
    Rendered(Size<Pixels>),
}

struct Request {
    revision: u64,
    name: String,
    text: Rope,
    native: bool,
    captions: bool,
}

struct PendingScan {
    request: Weak<Request>,
    lock: Arc<Mutex<()>>,
    debounce: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Scan {
    Skip,
    Now,
    Background { native: bool, captions: bool },
}

impl Source {
    pub(super) fn refresh_syntax(
        &mut self,
        edit: Option<&InputEditsEvent>,
        cx: &mut Context<Self>,
    ) {
        let Some(revision) = self.applied.filter(|_| self.has_text(cx)) else {
            self.syntax.install(Highlights::default());
            self.paint_syntax(cx);
            return;
        };
        let name = self.location.name();
        let text = self.editor.read(cx).text();
        match plan(name, text, desktop_syntax::supports(name)) {
            Scan::Skip => self.syntax.install(Highlights::default()),
            Scan::Now => self.syntax.install(Highlights {
                captions: links::ranges(&text.to_string()),
                ..Default::default()
            }),
            Scan::Background { native, captions } => {
                let request = Request {
                    revision,
                    name: name.to_owned(),
                    text: text.clone(),
                    native,
                    captions,
                };
                let keep_tracked =
                    self.syntax.native() == native && edit.is_some_and(preserves_ranges);
                self.scan_syntax(request, cx);
                self.update_decorations(keep_tracked, cx);
                return;
            }
        }
        self.paint_syntax(cx);
    }

    fn scan_syntax(&mut self, request: Request, cx: &mut Context<Self>) {
        self.syntax.queue(request, |pending| {
            cx.spawn(async move |weak, cx| {
                if pending.debounce {
                    cx.background_executor().timer(DEBOUNCE).await;
                }
                let Some(worker) = pending.acquire().await else {
                    return;
                };
                let (scan, result) = cx.background_spawn(worker).await;
                let _ = weak.update(cx, |this, cx| this.finish_syntax(&scan, result, cx));
            })
        });
    }

    fn finish_syntax(
        &mut self,
        request: &Arc<Request>,
        result: Highlights,
        cx: &mut Context<Self>,
    ) {
        let document = self.document.read(cx);
        if self.location.path != document.location.path
            || self.applied != Some(document.content.revision)
        {
            return;
        }
        if self.syntax.complete(
            request,
            document.content.revision,
            self.location.name(),
            self.editor.read(cx).text(),
            result,
        ) {
            self.paint_syntax(cx);
        }
    }

    pub(super) fn paint_syntax(&mut self, cx: &mut Context<Self>) {
        self.update_decorations(false, cx);
    }

    fn update_decorations(&mut self, keep_tracked: bool, cx: &mut Context<Self>) {
        let bytes = self
            .syntax
            .native()
            .then(|| self.editor.read(cx).text().len());
        let needs_layers = bytes.is_some() || !self.syntax.highlights.captions.is_empty();
        if self.syntax.layers.is_none() && needs_layers {
            self.syntax.layers = Some(self.editor.update(cx, Layers::new));
        }
        if let Some(layers) = &self.syntax.layers {
            layers.paint(bytes, &self.syntax.highlights, keep_tracked, cx);
        }
        self.syntax.invalidate_render();
        cx.notify();
    }
}

impl Syntax {
    fn queue(&mut self, request: Request, spawn: impl FnOnce(PendingScan) -> Task<()>) {
        let request = Arc::new(request);
        let task = spawn(PendingScan {
            request: Arc::downgrade(&request),
            lock: self.scan_lock.clone(),
            debounce: matches!(self.progress, Progress::Scanning { .. }),
        });
        self.progress = Progress::Scanning {
            request,
            _task: task,
        };
        self.highlights = Highlights::default();
    }

    fn install(&mut self, highlights: Highlights) {
        self.progress = Progress::AwaitingRender;
        self.highlights = highlights;
    }

    fn complete(
        &mut self,
        request: &Arc<Request>,
        revision: u64,
        name: &str,
        text: &Rope,
        result: Highlights,
    ) -> bool {
        let Progress::Scanning {
            request: active, ..
        } = &self.progress
        else {
            return false;
        };
        if !Arc::ptr_eq(active, request)
            || request.revision != revision
            || request.name != name
            || &request.text != text
        {
            return false;
        }
        self.install(result);
        true
    }

    fn native(&self) -> bool {
        match &self.progress {
            Progress::Scanning { request, .. } => request.native,
            _ => self.highlights.spans.is_some(),
        }
    }

    fn invalidate_render(&mut self) {
        if matches!(self.progress, Progress::Rendered(_)) {
            self.progress = Progress::AwaitingRender;
        }
    }

    pub(super) fn rendered(&mut self, viewport: Size<Pixels>) {
        if !matches!(self.progress, Progress::Scanning { .. }) {
            self.progress = Progress::Rendered(viewport);
        }
    }

    pub(super) fn ready(&self, viewport: Size<Pixels>) -> bool {
        matches!(self.progress, Progress::Rendered(size) if size == viewport)
    }
}

impl PendingScan {
    async fn acquire(self) -> Option<impl Future<Output = (Arc<Request>, Highlights)>> {
        let guard = self.lock.lock_owned().await;
        let request = self.request.upgrade()?;
        Some(async move {
            let _guard = guard;
            let result = request.run();
            (request, result)
        })
    }
}

impl Request {
    fn run(&self) -> Highlights {
        let text = self.text.to_string();
        let spans = if self.native {
            desktop_syntax::highlight(&self.name, &text)
        } else {
            None
        };
        let captions = if self.captions {
            links::ranges(&text)
        } else {
            vec![]
        };
        Highlights { spans, captions }
    }
}

fn preserves_ranges(event: &InputEditsEvent) -> bool {
    !event.edits().is_empty()
        && event.edits().iter().all(|(edit, _)| {
            edit.start_byte == edit.old_end_byte || edit.start_byte == edit.new_end_byte
        })
}

fn plan(name: &str, text: &Rope, supported: bool) -> Scan {
    if text.len() > PARSE_LIMIT || text.len() == 0 {
        return Scan::Skip;
    }
    let captions = language(name) == "markdown" && text.chunks().any(|chunk| chunk.contains('['));
    if supported || (captions && text.len() > INLINE_LIMIT) {
        Scan::Background {
            native: supported,
            captions,
        }
    } else if captions {
        Scan::Now
    } else {
        Scan::Skip
    }
}
