use alacritty_terminal::{index::Point as CellPoint, term::TermMode};
use gpui::{Modifiers, MouseButton, NavigationDirection};

#[derive(Default)]
pub(super) struct Reports {
    held: Vec<MouseButton>,
}

impl Reports {
    pub fn active(&self) -> bool {
        !self.held.is_empty()
    }

    pub fn press(
        &mut self,
        mode: TermMode,
        pressed: MouseButton,
        cell: CellPoint<usize>,
        modifiers: Modifiers,
    ) -> Option<String> {
        let data = mouse_sequence(mode, button(pressed), cell, false, modifiers);
        if data.is_empty() {
            return None;
        }
        self.held.retain(|b| *b != pressed);
        self.held.push(pressed);
        Some(data)
    }

    pub fn motion(
        &self,
        mode: TermMode,
        cell: CellPoint<usize>,
        modifiers: Modifiers,
    ) -> Option<String> {
        let drag = self.active() && mode.contains(TermMode::MOUSE_DRAG);
        if !drag && !mode.contains(TermMode::MOUSE_MOTION) {
            return None;
        }
        let code = self.held.last().copied().map_or(3, button) + 32;
        let data = mouse_sequence(mode, code, cell, false, modifiers);
        (!data.is_empty()).then_some(data)
    }

    pub fn release(
        &mut self,
        mode: TermMode,
        released: MouseButton,
        cell: CellPoint<usize>,
        modifiers: Modifiers,
    ) -> Option<String> {
        let index = self.held.iter().position(|b| *b == released)?;
        self.held.remove(index);
        if !mode.intersects(TermMode::MOUSE_MODE) {
            return None;
        }
        let data = mouse_sequence(mode, button(released), cell, true, modifiers);
        (!data.is_empty()).then_some(data)
    }
}

fn button(button: MouseButton) -> u8 {
    match button {
        MouseButton::Left => 0,
        MouseButton::Middle => 1,
        MouseButton::Right => 2,
        MouseButton::Navigate(NavigationDirection::Back) => 128,
        MouseButton::Navigate(NavigationDirection::Forward) => 129,
    }
}

pub(super) fn mouse_sequence(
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
    if code >= 128 {
        return String::new();
    }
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
    use alacritty_terminal::index::Column;

    #[test]
    fn drag_tracks_chorded_buttons_and_pairs_each_release_once() {
        let mut reports = Reports::default();
        let mode = TermMode::SGR_MOUSE | TermMode::MOUSE_DRAG;
        let point = CellPoint::new(1, Column(2));
        let m = Modifiers::none();
        assert_eq!(reports.motion(mode, point, m), None);
        assert_eq!(
            reports.press(mode, MouseButton::Left, point, m).as_deref(),
            Some("\x1b[<0;3;2M")
        );
        assert_eq!(
            reports.press(mode, MouseButton::Right, point, m).as_deref(),
            Some("\x1b[<2;3;2M")
        );
        assert_eq!(
            reports.motion(mode, point, m).as_deref(),
            Some("\x1b[<34;3;2M")
        );
        assert_eq!(
            reports
                .release(mode, MouseButton::Right, point, m)
                .as_deref(),
            Some("\x1b[<2;3;2m")
        );
        assert_eq!(
            reports.motion(mode, point, m).as_deref(),
            Some("\x1b[<32;3;2M")
        );
        assert_eq!(
            reports
                .release(mode, MouseButton::Left, point, m)
                .as_deref(),
            Some("\x1b[<0;3;2m")
        );
        assert_eq!(reports.release(mode, MouseButton::Left, point, m), None);
        assert_eq!(reports.motion(mode, point, m), None);
    }

    #[test]
    fn disabled_capture_and_unencodable_presses_cannot_leave_phantom_drags() {
        let mut reports = Reports::default();
        let mode = TermMode::MOUSE_DRAG;
        let p = CellPoint::new(0, Column(0));
        let far = CellPoint::new(0, Column(95));
        let m = Modifiers::none();
        assert_eq!(reports.press(mode, MouseButton::Middle, far, m), None);
        assert_eq!(reports.release(mode, MouseButton::Middle, p, m), None);
        let back = MouseButton::Navigate(NavigationDirection::Back);
        assert_eq!(reports.press(mode, back, p, m), None);
        let sgr = mode | TermMode::SGR_MOUSE;
        assert_eq!(
            reports.press(sgr, back, p, m).as_deref(),
            Some("\x1b[<128;1;1M")
        );
        assert_eq!(reports.release(TermMode::NONE, back, p, m), None);
        assert_eq!(reports.motion(sgr, p, m), None);
    }
}
