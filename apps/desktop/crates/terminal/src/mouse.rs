mod click;
mod scroll;

use alacritty_terminal::{
    grid::Scroll,
    index::{Column, Point as CellPoint, Side},
    selection::SelectionType,
    term::TermMode,
};
use gpui::{
    Context, Modifiers, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point,
    ScrollEvent, Task, Window,
};

use crate::{
    TerminalPane,
    engine::Command,
    links::Link,
    screen::{Local, Snapshot},
};
use click::Click;

type Hit = (CellPoint<usize>, Side);

#[derive(Default)]
pub(super) struct Pointer {
    scroll: scroll::Wheel,
    selecting: bool,
    last: Option<Hit>,
    reporting: Option<MouseButton>,
    press: Option<Click>,
    scroll_task: Option<Task<()>>,
    scroll_speed: i32,
}

impl Pointer {
    fn move_to(&mut self, hit: Hit, inside: bool) -> Option<Hit> {
        let last = self.last.replace(hit);
        if !inside || last != Some(hit) {
            self.press = None;
        }
        last
    }

    fn release(&mut self, hit: Hit, target: Option<Click>) -> Option<Click> {
        let pressed = self.press.take()?;
        (self.last == Some(hit) && target.as_ref() == Some(&pressed)).then_some(pressed)
    }
}

impl TerminalPane {
    pub(super) fn link_under_pointer(
        &self,
        position: Point<Pixels>,
        modifiers: Modifiers,
        cx: &Context<Self>,
    ) -> Option<Link> {
        let reporting = self.mode().intersects(TermMode::MOUSE_MODE);
        if !link_modifiers(modifiers, Modifiers::secondary_key(cx), reporting) {
            return None;
        }
        let (screen, index) = self.screen_index(position)?;
        screen.link_at(index)
    }

    /// Selection drags clamp to the viewport. Clicks require an actual painted cell.
    fn screen_index(&self, position: Point<Pixels>) -> Option<(&Snapshot, usize)> {
        if !self.visible || !self.geometry.bounds.contains(&position) {
            return None;
        }
        let screen = self.screen.as_ref()?;
        let (point, _) = self.cell_at(position)?;
        if self.viewport?.size != screen.size
            || !self
                .geometry
                .rect(point.column.0, point.line, 1)
                .contains(&position)
        {
            return None;
        }
        Some((screen, point.line * screen.size.cols + point.column.0))
    }

    fn cell_at(&self, position: Point<Pixels>) -> Option<Hit> {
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
            // The workspace also needs the left press to activate this split.
            if e.button != MouseButton::Left {
                cx.stop_propagation();
            }
            return;
        }
        if e.button == MouseButton::Middle {
            self.paste_selection(window, cx);
            return;
        }
        if e.button != MouseButton::Left {
            return;
        }
        self.pointer.press = if e.click_count == 1 {
            self.click_target(e.position, e.modifiers, cx)
        } else {
            None
        };
        self.pointer.selecting = true;
        if e.modifiers.shift
            && !mode.intersects(TermMode::MOUSE_MODE)
            && self.screen.as_ref().is_some_and(|s| s.selection.is_some())
        {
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
        let inside = self.geometry.bounds.contains(&e.position);
        let last = self.pointer.move_to((cell, side), inside);
        if last.map(|p| p.0) != Some(cell) && e.modifiers.secondary(cx) {
            cx.notify();
        }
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

    pub(super) fn mouse_up(&mut self, e: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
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
            // Re-read the target on release. Output may have changed under the pointer.
            let target = self
                .pointer
                .press
                .as_ref()
                .and_then(|_| self.click_target(e.position, e.modifiers, cx));
            if let Some(pressed) = self.pointer.release((cell, side), target) {
                match pressed {
                    Click::Link(link) => cx.open_url(&link.target),
                    Click::Move(keys) => self.input(keys),
                }
            } else if self.pointer.last != Some((cell, side)) {
                self.command(Command::Local(Local::Extend(cell, side)));
            }
            self.pointer.selecting = false;
            self.pointer.scroll_task = None;
            self.update_primary();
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

    pub(super) fn wheel(&mut self, e: &ScrollEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Some((cell, _)) = self.cell_at(e.position) else {
            return;
        };
        cx.stop_propagation();
        let mode = self.mode();
        let mac_scale = cfg!(target_os = "macos").then(|| window.scale_factor());
        if let Some(command) = self
            .pointer
            .scroll
            .command(e, self.geometry, mac_scale, mode, cell)
        {
            self.command(command);
        }
    }
}

fn link_modifiers(modifiers: Modifiers, mut shortcut: Modifiers, reporting: bool) -> bool {
    // Shift bypasses application mouse capture, leaving the usual link modifier.
    shortcut.shift = reporting;
    modifiers == shortcut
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
    fn activation_requires_one_undragged_press_and_the_same_target_on_release() {
        let hit = (CellPoint::new(1, Column(2)), Side::Left);
        let link = |name: &str| {
            Click::Link(Link {
                cells: 12..16,
                target: format!("https://{name}.example"),
            })
        };
        let press = || Pointer {
            last: Some(hit),
            press: Some(link("a")),
            ..Pointer::default()
        };

        let mut pointer = press();
        assert!(pointer.release(hit, Some(link("a"))).is_some());
        assert!(pointer.release(hit, Some(link("a"))).is_none());
        assert!(press().release(hit, Some(link("b"))).is_none());
        assert!(press().release(hit, None).is_none());
        let mut drag = press();
        drag.move_to((CellPoint::new(1, Column(3)), Side::Left), true);
        drag.move_to(hit, true);
        assert!(drag.release(hit, Some(link("a"))).is_none());
        let mut exit = press();
        exit.move_to(hit, false);
        assert!(exit.release(hit, Some(link("a"))).is_none());
    }

    #[test]
    fn link_clicks_respect_the_platform_modifier_and_application_mouse_capture() {
        for key in [Modifiers::command(), Modifiers::control()] {
            let shifted = Modifiers { shift: true, ..key };
            assert!(link_modifiers(key, key, false));
            assert!(!link_modifiers(key, key, true));
            assert!(link_modifiers(shifted, key, true));
            assert!(!link_modifiers(shifted, key, false));
            assert!(!link_modifiers(Modifiers::none(), key, false));
        }
    }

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
