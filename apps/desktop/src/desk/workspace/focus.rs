use crate::desk::{Desk, Destination};
use gpui::{Context, Window};
use gpui_component::WindowExt;

#[derive(Default)]
pub(in crate::desk) struct OpenFocus(u64);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::desk) struct FocusRequest {
    source: Option<Destination>,
    revision: u64,
}

impl OpenFocus {
    pub(in crate::desk) fn cancel(&mut self) {
        self.0 = self.0.wrapping_add(1);
    }

    pub(in crate::desk) fn begin(&mut self, source: Option<Destination>) -> FocusRequest {
        self.cancel();
        FocusRequest {
            source,
            revision: self.0,
        }
    }

    fn accepts(&self, request: &FocusRequest, current: Option<Destination>) -> bool {
        self.0 == request.revision && request.source == current
    }
}

impl Desk {
    pub(in crate::desk) fn recover_keyboard_focus(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.panels_available()
            && !window
                .focused(cx)
                .is_some_and(|handle| handle.is_rendered(window))
            && window.focus_lost_restore_target(cx).as_ref() == Some(&self.focus)
            && !window.has_active_prompt()
            && !window.has_active_dialog(cx)
        {
            self.focus.focus(window, cx);
            window.defer(cx, |window, _| window.refresh());
        }
    }

    pub(in crate::desk) fn claim_open_focus(&mut self) -> FocusRequest {
        self.open_focus.begin(self.destination())
    }

    pub(in crate::desk) fn retains_open_focus(
        &self,
        request: &FocusRequest,
        window: &Window,
    ) -> bool {
        !self.archived() && self.still_selected(request, window)
    }

    pub(in crate::desk) fn still_selected(&self, request: &FocusRequest, window: &Window) -> bool {
        self.visible
            && !self.modal_open()
            && !window.has_active_prompt()
            && self.context_menu.is_none()
            && self.open_focus.accepts(request, self.destination())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(pane: &str) -> Option<Destination> {
        Some(Destination {
            workspace: "wren".into(),
            pane: pane.into(),
        })
    }

    #[test]
    fn a_delayed_file_picker_cannot_pull_the_user_off_chat() {
        let mut focus = OpenFocus::default();
        let request = focus.begin(tab("blank"));
        assert!(focus.accepts(&request, tab("blank")));
        assert!(!focus.accepts(&request, tab("chat")));
        assert!(!focus.accepts(&request, None));
    }

    #[test]
    fn returning_to_the_same_tab_after_navigation_or_hiding_does_not_revive_focus() {
        let mut focus = OpenFocus::default();
        let request = focus.begin(tab("maple"));
        focus.cancel();
        assert!(!focus.accepts(&request, tab("maple")));
    }

    #[test]
    fn the_latest_request_wins_even_when_replies_arrive_out_of_order() {
        let mut focus = OpenFocus::default();
        let reopen = focus.begin(tab("maple"));
        let file = focus.begin(tab("maple"));
        assert!(focus.accepts(&file, tab("maple")));
        assert!(!focus.accepts(&reopen, tab("maple")));
    }
}
