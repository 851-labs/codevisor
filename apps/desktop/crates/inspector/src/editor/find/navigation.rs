use super::*;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Field {
    Query,
    Replacement,
}

#[derive(Default)]
pub(super) enum Navigation {
    #[default]
    Idle,
    Step(Range<usize>, bool),
    Resume(Field),
}

impl Navigation {
    fn interrupt(&mut self, field: Option<Field>) {
        *self = field.map_or(Self::Idle, Self::Resume);
    }

    pub(super) fn cancel_step(&mut self) {
        if matches!(self, Self::Step(..)) {
            *self = Self::Idle;
        }
    }

    pub(super) fn take_step(&mut self, position: &Range<usize>) -> Option<bool> {
        let Self::Step(start, backwards) = self else {
            return None;
        };
        let direction = (start == position).then_some(*backwards);
        *self = Self::Idle;
        direction
    }

    fn resume(&mut self, can_replace: bool) -> Option<Field> {
        match std::mem::take(self) {
            Self::Resume(Field::Replacement) if !can_replace => Some(Field::Query),
            Self::Resume(field) => Some(field),
            _ => None,
        }
    }
}

impl Source {
    pub(in crate::editor) fn interrupt_find(&mut self, window: &Window, cx: &App) {
        if self.line_dialog.is_some() {
            return;
        }
        if let Some(search) = self.search.as_mut().filter(|s| s.settings.open) {
            let field = if search.query.focus_handle(cx).is_focused(window) {
                Some(Field::Query)
            } else if search.settings.replace
                && search.replacement.focus_handle(cx).is_focused(window)
            {
                Some(Field::Replacement)
            } else {
                None
            };
            search.navigation.interrupt(field);
        }
    }

    pub(in crate::editor) fn cancel_find_navigation(&mut self) {
        if let Some(search) = self.search.as_mut() {
            search.navigation = Navigation::Idle;
        }
    }

    pub(in crate::editor) fn resume_focus(&mut self, window: &mut Window, cx: &mut App) {
        let editable = self.editable(cx);
        if self.can_find(cx)
            && let Some(search) = self.search.as_mut().filter(|s| s.settings.open)
            && let Some(field) = search
                .navigation
                .resume(search.settings.replacing(editable))
        {
            let input = match field {
                Field::Query => &search.query,
                Field::Replacement => &search.replacement,
            };
            input.focus_handle(cx).focus(window, cx);
        } else {
            self.focus(window, cx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Field, Navigation};

    #[test]
    fn switching_to_preview_supersedes_a_delayed_step_at_the_same_caret() {
        let mut navigation = Navigation::Step(2..8, true);
        navigation.interrupt(None);
        assert_eq!(navigation.take_step(&(2..8)), None);
        assert_eq!(navigation.resume(true), None);
    }

    #[test]
    fn a_scan_during_go_to_line_preserves_the_field_for_one_return() {
        let mut navigation = Navigation::Step(0..0, false);
        navigation.interrupt(Some(Field::Replacement));
        navigation.cancel_step();
        assert_eq!(navigation.take_step(&(0..0)), None);
        assert_eq!(navigation.resume(true), Some(Field::Replacement));
        assert_eq!(navigation.resume(true), None);
        navigation.interrupt(Some(Field::Replacement));
        assert_eq!(navigation.resume(false), Some(Field::Query));
        navigation.interrupt(Some(Field::Query));
        assert_eq!(navigation.resume(true), Some(Field::Query));
    }

    #[test]
    fn delayed_navigation_requires_the_original_selection_and_is_consumed_once() {
        let mut navigation = Navigation::Step(2..8, true);
        assert_eq!(navigation.take_step(&(2..8)), Some(true));
        assert_eq!(navigation.take_step(&(2..8)), None);
        navigation = Navigation::Step(4..6, false);
        assert_eq!(navigation.take_step(&(4..4)), None);
        assert_eq!(navigation.take_step(&(4..6)), None);
    }
}
