use alacritty_terminal::{
    grid::Scroll,
    index::{Column, Point as CellPoint, Side},
    selection::SelectionType,
    term::TermMode,
};
use gpui::{
    Context, Modifiers, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point,
    ScrollDelta, ScrollEvent, Task, Window,
};

use crate::{TerminalPane, engine::Command, screen::Local};

#[derive(Default)]
pub(super) struct Pointer {
    scroll: f32,
    selecting: bool,
    last: Option<(CellPoint<usize>, Side)>,
    reporting: Option<MouseButton>,
    scroll_task: Option<Task<()>>,
    scroll_speed: i32,
}

impl TerminalPane {
    fn cell_at(&self, position: Point<Pixels>) -> Option<(CellPoint<usize>, Side)> {
        let size = self.viewport?.size;
        let pos = position - self.geometry.bounds.origin;
        let x = pos.x / self.geometry.width;
        let y = pos.y / self.geometry.height;
        let side = if x < 0. || (x < size.cols as f32 && x.fract() < 0.5) {
            Side::Left
        } else {
            Side::Right
        };
        Some((
            CellPoint::new(
                (y as usize).min(size.rows - 1),
                Column((x as usize).min(size.cols - 1)),
            ),
            side,
        ))
    }

    pub(super) fn mouse_down(
        &mut self,
        e: &MouseDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((cell, side)) = self.cell_at(e.position) else {
            return;
        };
        self.focus(window, cx);
        let mode = self.mode();
        self.pointer.last = Some((cell, side));
        if mode.intersects(TermMode::MOUSE_MODE) && !e.modifiers.shift {
            self.pointer.reporting = Some(e.button);
            self.command(Command::Mouse(mouse_sequence(
                mode,
                button(e.button),
                cell,
                false,
                e.modifiers,
            )));
            cx.stop_propagation();
            return;
        }
        if e.button == MouseButton::Middle {
            self.paste_clipboard(window, cx);
            return;
        }
        if e.button != MouseButton::Left {
            return;
        }
        if (e.modifiers.platform || (!cfg!(target_os = "macos") && e.modifiers.control))
            && let Some(screen) = &self.screen
            && let Some(link) = screen
                .cells
                .get(cell.line * screen.size.cols + cell.column.0)
                .and_then(|c| c.hyperlink())
            && (link.uri().starts_with("https://") || link.uri().starts_with("http://"))
        {
            cx.open_url(link.uri());
            return;
        }
        self.pointer.selecting = true;
        if e.modifiers.shift && self.screen.as_ref().is_some_and(|s| s.selection.is_some()) {
            self.command(Command::Local(Local::Extend(cell, side)));
        } else {
            let ty = match e.click_count {
                2 => SelectionType::Semantic,
                3.. => SelectionType::Lines,
                _ if e.modifiers.alt => SelectionType::Block,
                _ => SelectionType::Simple,
            };
            self.command(Command::Local(Local::Select(ty, cell, side)));
        }
    }

    pub(super) fn mouse_move(
        &mut self,
        e: &MouseMoveEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((cell, side)) = self.cell_at(e.position) else {
            return;
        };
        let mode = self.mode();
        let last = self.pointer.last.replace((cell, side));
        if self.pointer.selecting && e.dragging() {
            self.auto_scroll(e.position.y, cx);
            if last == Some((cell, side)) {
                return;
            }
            self.command(Command::Local(Local::Extend(cell, side)));
        } else if !e.modifiers.shift
            && last.map(|p| p.0) != Some(cell)
            && (mode.contains(TermMode::MOUSE_MOTION)
                || (mode.contains(TermMode::MOUSE_DRAG) && self.pointer.reporting.is_some()))
        {
            let code = self.pointer.reporting.map_or(3, button) + 32;
            self.command(Command::Mouse(mouse_sequence(
                mode,
                code,
                cell,
                false,
                e.modifiers,
            )));
        }
    }

    pub(super) fn mouse_up(&mut self, e: &MouseUpEvent, _: &mut Window, _: &mut Context<Self>) {
        let Some((cell, side)) = self.cell_at(e.position) else {
            return;
        };
        if self.pointer.reporting == Some(e.button) {
            self.command(Command::Mouse(mouse_sequence(
                self.mode(),
                button(e.button),
                cell,
                true,
                e.modifiers,
            )));
            self.pointer.reporting = None;
        } else if self.pointer.selecting && e.button == MouseButton::Left {
            if self.pointer.last != Some((cell, side)) {
                self.command(Command::Local(Local::Extend(cell, side)));
            }
            self.pointer.selecting = false;
            self.pointer.scroll_task = None;
        }
    }

    fn auto_scroll(&mut self, y: Pixels, cx: &mut Context<Self>) {
        let bounds = self.geometry.bounds;
        let distance = if y < bounds.top() {
            bounds.top() - y
        } else if y > bounds.bottom() {
            bounds.bottom() - y
        } else {
            self.pointer.scroll_task = None;
            return;
        };
        let lines = distance / self.geometry.height;
        self.pointer.scroll_speed = (lines.signum() * lines.abs().ceil().clamp(1., 8.)) as i32;
        if self.pointer.scroll_task.is_some() {
            return;
        }
        self.pointer.scroll_task = Some(cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor()
                    .timer(std::time::Duration::from_millis(35))
                    .await;
                if this
                    .update(cx, |pane, _| {
                        if let Some((cell, side)) = pane.pointer.last {
                            pane.command(Command::Local(Local::Scroll(Scroll::Delta(
                                pane.pointer.scroll_speed,
                            ))));
                            pane.command(Command::Local(Local::Extend(cell, side)));
                        }
                    })
                    .is_err()
                {
                    break;
                }
            }
        }));
    }

    pub(super) fn dragging(&self) -> bool {
        self.pointer.selecting || self.pointer.reporting.is_some()
    }

    pub(super) fn wheel(&mut self, e: &ScrollEvent, _: &mut Window, cx: &mut Context<Self>) {
        let Some((cell, _)) = self.cell_at(e.position) else {
            return;
        };
        self.pointer.scroll += match e.delta {
            ScrollDelta::Pixels(delta) => delta.y / self.geometry.height,
            ScrollDelta::Lines(delta) => delta.y,
        };
        let lines = (self.pointer.scroll as i32).clamp(-100, 100);
        self.pointer.scroll = self.pointer.scroll.fract();
        cx.stop_propagation();
        if lines == 0 {
            return;
        }
        let mode = self.mode();
        let data = if !e.modifiers.shift && mode.intersects(TermMode::MOUSE_MODE) {
            mouse_sequence(
                mode,
                if lines > 0 { 64 } else { 65 },
                cell,
                false,
                e.modifiers,
            )
        } else if !e.modifiers.shift
            && mode.contains(TermMode::ALT_SCREEN | TermMode::ALTERNATE_SCROLL)
        {
            let prefix = if mode.contains(TermMode::APP_CURSOR) {
                'O'
            } else {
                '['
            };
            let arrow = if lines > 0 { 'A' } else { 'B' };
            format!("\x1b{prefix}{arrow}")
        } else {
            self.command(Command::Local(Local::Scroll(Scroll::Delta(lines))));
            return;
        };
        self.command(Command::Mouse(data.repeat(lines.unsigned_abs() as usize)));
    }
}

fn button(button: MouseButton) -> u8 {
    match button {
        MouseButton::Left => 0,
        MouseButton::Middle => 1,
        MouseButton::Right => 2,
        MouseButton::Navigate(_) => 3,
    }
}

fn mouse_sequence(
    mode: TermMode,
    code: u8,
    cell: CellPoint<usize>,
    release: bool,
    m: Modifiers,
) -> String {
    let flags = 4 * u8::from(m.shift) + 8 * u8::from(m.alt) + 16 * u8::from(m.control);
    let x = cell.column.0 + 1;
    let y = cell.line + 1;
    if mode.contains(TermMode::SGR_MOUSE) {
        let action = if release { 'm' } else { 'M' };
        return format!("\x1b[<{};{x};{y}{action}", code + flags);
    }
    // The wire accepts UTF-8 strings, so only encode representable X10 coordinates.
    let max = if mode.contains(TermMode::UTF8_MOUSE) {
        2015
    } else {
        95
    };
    if x > max || y > max {
        return String::new();
    }
    let code = if release { 3 } else { code };
    let coordinate = |n: usize| char::from_u32(n as u32 + 32).unwrap_or_default();
    format!(
        "\x1b[M{}{}{}",
        char::from(code + flags + 32),
        coordinate(x),
        coordinate(y)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mouse_protocol_uses_one_based_positions_and_distinct_release_sequences() {
        let p = CellPoint::new(1, Column(2));
        let plain = Modifiers::default();
        let ctrl = Modifiers {
            control: true,
            ..plain
        };
        assert_eq!(
            mouse_sequence(TermMode::SGR_MOUSE, 0, p, false, ctrl),
            "\x1b[<16;3;2M"
        );
        assert_eq!(
            mouse_sequence(TermMode::SGR_MOUSE, 0, p, true, plain),
            "\x1b[<0;3;2m"
        );
        assert_eq!(
            mouse_sequence(TermMode::NONE, 0, p, true, plain),
            "\x1b[M##\""
        );
        assert_eq!(
            mouse_sequence(TermMode::SGR_MOUSE, 64, p, false, plain),
            "\x1b[<64;3;2M"
        );
    }
}
