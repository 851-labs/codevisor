mod frames;

use frames::{Cells, Frames};
use std::{
    sync::{Arc, OnceLock, mpsc},
    time::Instant,
};

use alacritty_terminal::{
    Term,
    event::{Event, EventListener, WindowSize},
    grid::{Dimensions, Scroll},
    index::{Line, Point, Side},
    selection::{Selection, SelectionRange, SelectionType},
    term::{ClipboardType, RenderableCursor, TermMode, color::Colors},
    vte::{Parser, ansi::Processor},
};

use crate::{
    accessibility::{Cache, Document, NativeSelection},
    colors::Theme,
    control::Control,
    echo::{Echo, Overlay},
    prompts::{self, ClickMode, Marker, Prompts},
    protocol::Size,
    selection::{Adjustment, Direction},
    settings::Settings,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Viewport {
    pub size: Size,
    pub cell_width: u16,
    pub cell_height: u16,
    pub theme: Theme,
}

impl Viewport {
    fn window_size(self) -> WindowSize {
        WindowSize {
            num_lines: self.size.rows as u16,
            num_cols: self.size.cols as u16,
            cell_width: self.cell_width,
            cell_height: self.cell_height,
        }
    }
}

pub(super) struct Snapshot {
    pub settings: Arc<Settings>,
    pub document: Option<Arc<Document>>,
    pub cells: Cells,
    pub prediction: Option<Overlay>,
    pub size: Size,
    pub selection: Option<SelectionRange>,
    pub selection_reversed: bool,
    pub line_selection: bool,
    pub native_selection: OnceLock<Option<NativeSelection>>,
    pub caret_column: usize,
    pub prompt_click: Option<(ClickMode, usize)>,
    pub cursor: RenderableCursor,
    pub pointer: gpui::CursorStyle,
    pub blink: bool,
    pub offset: usize,
    pub mode: TermMode,
    pub colors: Colors,
}

pub(super) type ClipboardReply = std::sync::Arc<dyn Fn(&str) -> String + Send + Sync>;
pub(super) enum Effect {
    Reply(String),
    Title(String),
    Clipboard(ClipboardType, String),
    ClipboardRead(ClipboardType, ClipboardReply),
    Bell,
}

pub(super) enum Local {
    Scroll(Scroll),
    Prompt(Prompt, u8),
    Adjust(Adjustment),
    ScrollToSelection,
    Select(SelectionType, Point<usize>, Side),
    Extend(Point<usize>, Side),
    SelectAll,
    Follow,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Prompt {
    Previous,
    Next,
}

struct Events(mpsc::Sender<Event>);

impl EventListener for Events {
    fn send_event(&self, event: Event) {
        if matches!(
            event,
            Event::MouseCursorDirty | Event::CursorBlinkingChange | Event::Wakeup
        ) {
            return;
        }
        let _ = self.0.send(event);
    }
}

pub(super) struct Screen {
    settings: Arc<Settings>,
    pub viewport: Viewport,
    pub echo: Echo,
    term: Term<Events>,
    frames: Frames,
    parser: Processor,
    controls: Parser,
    report_theme: bool,
    pointer: gpui::CursorStyle,
    prompts: Prompts,
    direction: Direction,
    events: mpsc::Receiver<Event>,
    sync_replayed: bool,
    accessibility: Option<Cache>,
}

impl Screen {
    pub fn new(viewport: Viewport) -> Self {
        Self::configured(viewport, Arc::default())
    }

    fn configured(viewport: Viewport, settings: Arc<Settings>) -> Self {
        let (tx, events) = mpsc::channel();
        let mut config = settings.term_config();
        Self {
            settings,
            prompts: Prompts::new(&mut config),
            direction: Direction::default(),
            frames: Frames::default(),
            term: Term::new(config, &viewport.size, Events(tx)),
            parser: Processor::new(),
            controls: Parser::new(),
            report_theme: false,
            pointer: gpui::CursorStyle::IBeam,
            echo: Echo::default(),
            viewport,
            events,
            sync_replayed: false,
            accessibility: None,
        }
    }

    pub fn configure(&mut self, settings: Arc<Settings>) {
        let mut config = settings.term_config();
        Prompts::reserve_history(&mut config);
        self.term.set_options(config);
        self.settings = settings;
        let _refreshed_title = self.events.try_recv();
    }

    pub fn mode(&self) -> TermMode {
        *self.term.mode()
    }

    pub fn set_accessible(&mut self, active: bool) {
        self.accessibility = active.then(Cache::default);
    }

    pub fn accessibility_deadline(&self) -> Option<Instant> {
        self.accessibility.as_ref()?.deadline
    }

    fn invalidate_document(&mut self) {
        if let Some(cache) = &mut self.accessibility {
            *cache = Cache::default();
        }
    }

    pub fn reset(&mut self) {
        let active = self.accessibility.is_some();
        *self = Self::configured(self.viewport, self.settings.clone());
        self.set_accessible(active);
    }

    pub fn resize(&mut self, viewport: Viewport) -> Option<String> {
        if self.viewport.size != viewport.size {
            self.invalidate_document();
            self.prompts.resize(&mut self.term, viewport.size);
        }
        let changed = self.viewport.theme.dark != viewport.theme.dark;
        self.viewport = viewport;
        (changed && self.report_theme).then(|| viewport.theme.report())
    }

    pub fn write(&mut self, bytes: &[u8], replayed: bool, reset: bool) -> Vec<Effect> {
        if reset {
            self.reset();
        }
        if let Some(cache) = &mut self.accessibility {
            cache.changed();
        }
        let mut effects = if !replayed && self.sync_replayed {
            self.finish_sync()
        } else {
            Vec::new()
        };
        for mut chunk in bytes.chunks(prompts::BATCH) {
            while !chunk.is_empty() {
                let mut control = Control::None;
                let n = self.controls.advance_until_terminated(&mut control, chunk);
                self.parser.advance(&mut self.term, &chunk[..n]);
                chunk = &chunk[n..];
                self.control(control, replayed, &mut effects);
            }
            self.prompts.trim(&mut self.term);
        }
        self.sync_replayed = replayed && self.sync_deadline().is_some();
        if replayed || self.mode().contains(TermMode::ALT_SCREEN) {
            self.echo.clear();
        } else {
            self.echo.received(bytes);
        }
        effects.extend(self.effects(replayed));
        effects
    }

    fn control(&mut self, control: Control, replayed: bool, effects: &mut Vec<Effect>) {
        match control {
            Control::None => {}
            Control::Pointer(style) => self.pointer = style,
            Control::Prompt(marker) => {
                if matches!(marker, Marker::Clear) {
                    self.invalidate_document();
                }
                let marker = if self.sync_deadline().is_some() {
                    Marker::Output
                } else {
                    marker
                };
                self.prompts.mark(&mut self.term, marker);
            }
            Control::Reset => {
                effects.extend(self.effects(replayed));
                self.invalidate_document();
                self.prompts.mark(&mut self.term, Marker::Clear);
                self.pointer = gpui::CursorStyle::IBeam;
                self.report_theme = false;
            }
            Control::QueryTheme => {
                if !replayed {
                    effects.extend(self.effects(false));
                    effects.push(Effect::Reply(self.viewport.theme.report()));
                }
            }
            Control::ReportTheme(enabled) => {
                effects.extend(self.effects(replayed));
                self.report_theme = enabled;
            }
        }
    }

    pub fn sync_deadline(&self) -> Option<Instant> {
        self.parser.sync_timeout().sync_timeout()
    }

    pub fn finish_sync(&mut self) -> Vec<Effect> {
        if self.sync_deadline().is_none() {
            return vec![];
        }
        self.parser.stop_sync(&mut self.term);
        if let Some(cache) = &mut self.accessibility {
            cache.changed();
        }
        self.prompts.trim(&mut self.term);
        let replayed = std::mem::take(&mut self.sync_replayed);
        self.effects(replayed)
    }

    fn effects(&self, replayed: bool) -> Vec<Effect> {
        self.events
            .try_iter()
            .filter_map(|event| {
                Some(match event {
                    Event::Title(title) => Effect::Title(title),
                    Event::ResetTitle => Effect::Title(String::new()),
                    _ if replayed => return None,
                    Event::PtyWrite(text) if text == "\x1b[?2031;0$y" => {
                        let state = if self.report_theme { 1 } else { 2 };
                        Effect::Reply(format!("\x1b[?2031;{state}$y"))
                    }
                    Event::PtyWrite(text) => Effect::Reply(text),
                    Event::TextAreaSizeRequest(format) => {
                        Effect::Reply(format(self.viewport.window_size()))
                    }
                    Event::ColorRequest(index, format) => {
                        let value = self
                            .viewport
                            .theme
                            .indexed(index, &self.settings.colors(*self.term.colors()));
                        Effect::Reply(format(value))
                    }
                    Event::ClipboardLoad(target, format) => Effect::ClipboardRead(target, format),
                    Event::ClipboardStore(target, text) => Effect::Clipboard(target, text),
                    Event::Bell => Effect::Bell,
                    _ => return None,
                })
            })
            .collect()
    }

    fn point(&self, point: Point<usize>) -> Point {
        let line = point.line.min(self.term.screen_lines() - 1) as i32
            - self.term.grid().display_offset() as i32;
        Point::new(Line(line), point.column.min(self.term.last_column()))
    }

    pub fn selected_text(&self) -> Option<String> {
        self.term.selection_to_string().filter(|s| !s.is_empty())
    }

    pub fn copy(&mut self, explicit: bool) -> Option<String> {
        let text = self.selected_text()?;
        if explicit && self.settings.clear_on_copy {
            self.term.selection = None;
        }
        Some(text)
    }

    pub fn local(&mut self, action: Local) {
        if matches!(
            action,
            Local::Select(..) | Local::Extend(..) | Local::SelectAll | Local::Adjust(_)
        ) && self.accessibility_deadline().is_some()
        {
            self.invalidate_document();
        }
        match action {
            Local::Scroll(scroll) => self.term.scroll_display(scroll),
            Local::Prompt(direction, count) => self.prompts.jump(&mut self.term, direction, count),
            Local::Adjust(adjustment) => self.direction.adjust(&mut self.term, adjustment),
            Local::ScrollToSelection => {
                if let Some(range) = self
                    .term
                    .selection
                    .as_ref()
                    .and_then(|s| s.to_range(&self.term))
                {
                    let delta = -range.start.line.0 - self.term.grid().display_offset() as i32;
                    self.term.scroll_display(Scroll::Delta(delta));
                }
            }
            Local::Select(ty, point, side) => {
                self.direction = Direction::default();
                self.term.selection = Some(Selection::new(ty, self.point(point), side));
            }
            Local::Extend(point, side) => {
                let point = self.point(point);
                self.direction.extend(&mut self.term, point, side);
            }
            Local::SelectAll => {
                self.direction = Direction::default();
                self.term.selection = crate::selection::select_all(&self.term);
            }
            Local::Follow => {
                if self.settings.clear_on_typing {
                    self.term.selection = None;
                }
                self.term.scroll_display(Scroll::Bottom);
            }
        }
    }

    pub fn snapshot(&mut self) -> Snapshot {
        self.snapshot_at(Instant::now())
    }

    pub fn snapshot_at(&mut self, now: Instant) -> Snapshot {
        let top = self.prompts.display_origin(&self.term);
        let cells = self.frames.capture(&mut self.term, top);
        let content = self.term.renderable_content();
        let mut caret = content.cursor.point;
        if self.term.grid().cursor.input_needs_wrap {
            caret.column.0 = self.viewport.size.cols;
        }
        Snapshot {
            settings: self.settings.clone(),
            document: self
                .accessibility
                .as_mut()
                .and_then(|cache| cache.read(&self.term, now, caret)),
            cells,
            prediction: self.echo.overlay(tokio::time::Instant::now()),
            size: self.viewport.size,
            selection: content.selection,
            selection_reversed: self.direction.reversed,
            line_selection: self
                .term
                .selection
                .as_ref()
                .is_some_and(|s| s.ty == SelectionType::Lines),
            native_selection: OnceLock::new(),
            caret_column: caret.column.0,
            prompt_click: self.prompts.click_target(&self.term),
            cursor: content.cursor,
            pointer: self.pointer,
            blink: self.term.cursor_style().blinking,
            offset: content.display_offset,
            mode: content.mode,
            colors: self.settings.colors(*content.colors),
        }
    }
}
