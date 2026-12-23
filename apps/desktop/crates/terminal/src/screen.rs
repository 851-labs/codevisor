use std::{sync::mpsc, time::Instant};

use alacritty_terminal::{
    Term,
    event::{Event, EventListener, WindowSize},
    grid::{Dimensions, Scroll},
    index::{Column, Line, Point, Side},
    selection::{Selection, SelectionRange, SelectionType},
    term::{Config, Osc52, RenderableCursor, TermMode, cell::Cell, color::Colors},
    vte::ansi::{CursorStyle, Processor},
};

use crate::{
    colors::Theme,
    echo::{Echo, Overlay},
    protocol::Size,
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
    pub cells: Vec<Cell>,
    pub prediction: Option<Overlay>,
    pub size: Size,
    pub selection: Option<SelectionRange>,
    pub cursor: RenderableCursor,
    pub blink: bool,
    pub offset: usize,
    pub mode: TermMode,
    pub colors: Colors,
}

pub(super) type ClipboardReply = std::sync::Arc<dyn Fn(&str) -> String + Send + Sync>;
pub(super) enum Effect {
    Reply(String),
    Title(String),
    Clipboard(String),
    ClipboardRead(ClipboardReply),
    Bell,
}

pub(super) enum Local {
    Scroll(Scroll),
    Select(SelectionType, Point<usize>, Side),
    Extend(Point<usize>, Side),
    SelectAll,
    Copy,
    Follow,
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
    pub viewport: Viewport,
    pub echo: Echo,
    term: Term<Events>,
    parser: Processor,
    events: mpsc::Receiver<Event>,
    sync_replayed: bool,
}

impl Screen {
    pub fn new(viewport: Viewport) -> Self {
        let (tx, events) = mpsc::channel();
        let config = Config {
            kitty_keyboard: true,
            osc52: Osc52::CopyPaste,
            default_cursor_style: CursorStyle {
                blinking: true,
                ..Default::default()
            },
            ..Config::default()
        };
        Self {
            term: Term::new(config, &viewport.size, Events(tx)),
            parser: Processor::new(),
            echo: Echo::default(),
            viewport,
            events,
            sync_replayed: false,
        }
    }

    pub fn mode(&self) -> TermMode {
        *self.term.mode()
    }

    pub fn resize(&mut self, viewport: Viewport) {
        if self.viewport.size != viewport.size {
            self.term.resize(viewport.size);
        }
        self.viewport = viewport;
    }

    pub fn write(&mut self, bytes: &[u8], replayed: bool, reset: bool) -> Vec<Effect> {
        if reset {
            *self = Self::new(self.viewport);
        }
        let mut effects = if !replayed && self.sync_replayed {
            self.finish_sync()
        } else {
            Vec::new()
        };
        self.parser.advance(&mut self.term, bytes);
        self.sync_replayed = replayed && self.sync_deadline().is_some();
        if replayed || self.mode().contains(TermMode::ALT_SCREEN) {
            self.echo.clear();
        } else {
            self.echo.received(bytes);
        }
        effects.extend(self.effects(replayed));
        effects
    }

    pub fn sync_deadline(&self) -> Option<Instant> {
        self.parser.sync_timeout().sync_timeout()
    }

    pub fn finish_sync(&mut self) -> Vec<Effect> {
        if self.sync_deadline().is_none() {
            return vec![];
        }
        self.parser.stop_sync(&mut self.term);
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
                    Event::PtyWrite(text) => Effect::Reply(text),
                    Event::TextAreaSizeRequest(format) => {
                        Effect::Reply(format(self.viewport.window_size()))
                    }
                    Event::ColorRequest(index, format) => {
                        let value = self.viewport.theme.indexed(index, self.term.colors());
                        Effect::Reply(format(value))
                    }
                    Event::ClipboardLoad(_, format) => Effect::ClipboardRead(format),
                    Event::ClipboardStore(_, text) => Effect::Clipboard(text),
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

    pub fn local(&mut self, action: Local) -> Option<String> {
        match action {
            Local::Scroll(scroll) => self.term.scroll_display(scroll),
            Local::Select(ty, point, side) => {
                self.term.selection = Some(Selection::new(ty, self.point(point), side));
            }
            Local::Extend(point, side) => {
                let point = self.point(point);
                if let Some(selection) = self.term.selection.as_mut() {
                    selection.update(point, side);
                }
            }
            Local::SelectAll => {
                let mut selection = Selection::new(
                    SelectionType::Simple,
                    Point::new(self.term.topmost_line(), Column(0)),
                    Side::Left,
                );
                selection.update(
                    Point::new(self.term.bottommost_line(), self.term.last_column()),
                    Side::Right,
                );
                self.term.selection = Some(selection);
            }
            Local::Copy => return self.term.selection_to_string().filter(|s| !s.is_empty()),
            Local::Follow => {
                self.term.selection = None;
                self.term.scroll_display(Scroll::Bottom);
            }
        }
        None
    }

    pub fn snapshot(&self) -> Snapshot {
        let content = self.term.renderable_content();
        let mut cells = Vec::with_capacity(self.term.screen_lines() * self.term.columns());
        cells.extend(content.display_iter.map(|cell| cell.cell.clone()));
        Snapshot {
            cells,
            prediction: self.echo.overlay(tokio::time::Instant::now()),
            size: self.viewport.size,
            selection: content.selection,
            cursor: content.cursor,
            blink: self.term.cursor_style().blinking,
            offset: content.display_offset,
            mode: content.mode,
            colors: *content.colors,
        }
    }
}
