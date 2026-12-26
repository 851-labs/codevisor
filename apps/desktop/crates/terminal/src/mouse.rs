mod click;
mod report;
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
use report::{Reports, mouse_sequence};

type Hit = (CellPoint<usize>, Side);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Press {
    Report,
    Select,
    Paste,
}

impl Press {
    fn for_event(event: &MouseDownEvent, transferring_focus: bool, captured: bool) -> Option<Self> {
        if transferring_focus && event.is_focusing() && !event.first_mouse {
            return None;
        }
        if captured {
            return Some(Self::Report);
        }
        match event.button {
            MouseButton::Left => Some(Self::Select),
            MouseButton::Middle => Some(Self::Paste),
            _ => None,
        }
    }
}

#[derive(Default)]
pub(super) struct Pointer {
    scroll: scroll::Wheel,
    selecting: bool,
    last: Option<Hit>,
    reports: Reports,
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
    fn mouse_mode(&self) -> TermMode {
        let mut mode = self.mode();
        if !self.settings.mouse_reporting {
            mode.remove(TermMode::MOUSE_MODE);
        }
        mode
    }

    pub(super) fn mouse_captured(&self, modifiers: Modifiers) -> bool {
        captured(self.mouse_mode(), modifiers, self.settings.capture_shift)
    }

    pub(super) fn link_under_pointer(
        &self,
        position: Point<Pixels>,
        modifiers: Modifiers,
        cx: &Context<Self>,
    ) -> Option<Link> {
        let reporting = self.mouse_mode().intersects(TermMode::MOUSE_MODE);
        if self.mouse_captured(modifiers)
            || !link_modifiers(modifiers, Modifiers::secondary_key(cx), reporting)
        {
            return None;
        }
        let (screen, index) = self.screen_index(position)?;
        if self.session.file_client().is_some() {
            screen.local_link_at(index)
        } else {
            screen.link_at(index)
        }
    }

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
        self.keyboard.cancel_sequence();
        let transferring_focus = window.is_window_active() && !self.handle.is_focused(window);
        self.focus(window, cx);
        let Some(action) =
            Press::for_event(e, transferring_focus, self.mouse_captured(e.modifiers))
        else {
            return;
        };
        let mode = self.mouse_mode();
        self.pointer.last = Some((cell, side));
        if action == Press::Report {
            if let Some(data) = self
                .pointer
                .reports
                .press(mode, e.button, cell, e.modifiers)
            {
                self.command(Command::Mouse(data));
            }
            if e.button != MouseButton::Left {
                cx.stop_propagation();
            }
            return;
        }
        if action == Press::Paste {
            self.paste_selection(window, cx);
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
        let mode = self.mouse_mode();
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
        } else if self.mouse_captured(e.modifiers)
            && last.map(|p| p.0) != Some(cell)
            && let Some(data) = self.pointer.reports.motion(mode, cell, e.modifiers)
        {
            self.command(Command::Mouse(data));
        }
    }

    pub(super) fn mouse_up(
        &mut self,
        e: &MouseUpEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((cell, side)) = self.cell_at(e.position) else {
            return;
        };
        let mode = self.mouse_mode();
        if let Some(data) = self
            .pointer
            .reports
            .release(mode, e.button, cell, e.modifiers)
        {
            self.command(Command::Mouse(data));
        } else if self.pointer.selecting && e.button == MouseButton::Left {
            let target = self
                .pointer
                .press
                .as_ref()
                .and_then(|_| self.click_target(e.position, e.modifiers, cx));
            if let Some(pressed) = self.pointer.release((cell, side), target) {
                match pressed {
                    Click::Link(link) => self.open_link(link, window, cx),
                    Click::Move(keys) => self.input(keys),
                }
            } else if self.pointer.last != Some((cell, side)) {
                self.command(Command::Local(Local::Extend(cell, side)));
            }
            self.pointer.selecting = false;
            self.pointer.scroll_task = None;
            self.copy_on_select();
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
        self.pointer.selecting || self.pointer.reports.active()
    }

    pub(super) fn wheel(&mut self, e: &ScrollEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Some((cell, _)) = self.cell_at(e.position) else {
            return;
        };
        cx.stop_propagation();
        let mode = self.mouse_mode();
        let mac_scale = cfg!(target_os = "macos").then(|| window.scale_factor());
        if let Some(command) = self.pointer.scroll.command(
            e,
            self.geometry,
            mac_scale,
            mode,
            cell,
            self.settings.capture_shift,
        ) {
            self.command(command);
        }
    }
}

fn captured(mode: TermMode, modifiers: Modifiers, capture_shift: bool) -> bool {
    mode.intersects(TermMode::MOUSE_MODE) && (!modifiers.shift || capture_shift)
}

fn link_modifiers(modifiers: Modifiers, mut shortcut: Modifiers, reporting: bool) -> bool {
    shortcut.shift = reporting;
    modifiers == shortcut
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_focus_clicks_do_not_start_a_selection_or_press_a_button_in_the_terminal_app() {
        let mut event = MouseDownEvent {
            button: MouseButton::Left,
            ..Default::default()
        };
        for (captured, action) in [(false, Press::Select), (true, Press::Report)] {
            event.first_mouse = false;
            assert_eq!(Press::for_event(&event, true, captured), None);
            assert_eq!(Press::for_event(&event, false, captured), Some(action));
            event.first_mouse = true;
            assert_eq!(Press::for_event(&event, true, captured), Some(action));
        }
        event.first_mouse = false;
        event.button = MouseButton::Middle;
        assert_eq!(Press::for_event(&event, true, false), Some(Press::Paste));
        event.button = MouseButton::Right;
        assert_eq!(Press::for_event(&event, true, true), Some(Press::Report));
        assert_eq!(Press::for_event(&event, true, false), None);
    }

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
