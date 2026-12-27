use gpui::{
    App, Div, ElementId, IntoElement, RenderOnce, ScrollHandle, Stateful, Window, div, prelude::*,
};
use std::cell::Cell;

#[derive(IntoElement)]
struct AttachmentTile {
    id: ElementId,
    index: usize,
    scroll: ScrollHandle,
    face: Stateful<Div>,
    remove: Option<Stateful<Div>>,
}

pub fn attachment_tile(
    id: ElementId,
    index: usize,
    scroll: &ScrollHandle,
    face: Stateful<Div>,
    remove: Option<Stateful<Div>>,
) -> impl IntoElement + use<> {
    AttachmentTile {
        id,
        index,
        scroll: scroll.clone(),
        face,
        remove,
    }
}

impl RenderOnce for AttachmentTile {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let state = window.use_keyed_state(self.id.clone(), cx, |_, cx| {
            (cx.focus_handle(), Cell::new(false))
        });
        let (focus, was_focused) = state.read(cx);
        let focused = focus.contains_focused(window, cx);
        if !was_focused.replace(focused) && focused && window.last_input_was_keyboard() {
            self.scroll.scroll_to_item(self.index);
        }

        div()
            .id(self.id)
            .track_focus(focus)
            .group("attachment-tile")
            .relative()
            .flex_none()
            .child(self.face)
            .children(
                self.remove
                    .map(|button| button.when(focused, |button| button.opacity(1.))),
            )
    }
}
