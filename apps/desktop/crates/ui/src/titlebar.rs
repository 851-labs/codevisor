use gpui::{Div, WindowControlArea, prelude::*};

pub fn titlebar(area: Div) -> Div {
    let area = area.window_control_area(WindowControlArea::Drag);
    #[cfg(target_os = "macos")]
    let area = area.on_mouse_down(gpui::MouseButton::Left, |event, window, cx| {
        let blocked = window.default_prevented() || cx.has_active_drag() || window.is_fullscreen();
        let Some(press) = press(event.click_count, blocked) else {
            return;
        };
        window.prevent_default();
        cx.stop_propagation();
        match press {
            Press::Move => window.start_window_move(),
            Press::DoubleClick => window.titlebar_double_click(),
        }
    });
    area
}

pub fn titlebar_control<T: InteractiveElement>(control: T) -> T {
    #[cfg(target_os = "macos")]
    let control = control.occlude();
    control
}

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Press {
    Move,
    DoubleClick,
}

#[cfg(any(target_os = "macos", test))]
fn press(count: usize, blocked: bool) -> Option<Press> {
    match (blocked, count) {
        (false, 1) => Some(Press::Move),
        (false, 2) => Some(Press::DoubleClick),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{Press, press};

    #[test]
    fn an_unhandled_title_press_moves_once_or_applies_the_system_double_click_action() {
        assert_eq!(press(1, false), Some(Press::Move));
        assert_eq!(press(2, false), Some(Press::DoubleClick));
        assert_eq!(press(3, false), None);
    }

    #[test]
    fn controls_active_drags_and_fullscreen_are_left_alone() {
        for count in 0..4 {
            assert_eq!(press(count, true), None);
        }
    }
}
