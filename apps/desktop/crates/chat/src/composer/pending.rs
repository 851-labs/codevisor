use crate::quotes;
use desktop_transcript::TranscriptPane;
use desktop_ui::{column, material};
use gpui::{AnyElement, App, Div, Entity, SharedString, Stateful, prelude::*, px};
use gpui_component::{input::TextareaState, label::Label};

fn bubble(content: impl IntoElement, cx: &App) -> Stateful<Div> {
    material::message_bubble(column().id("pending-text").min_w_0().max_w_full(), cx)
        .text_size(px(13.))
        .line_height(px(16.))
        .child(content)
}

pub fn opening_bubble(editor: &TextareaState, cx: &App) -> Option<AnyElement> {
    if editor.text().len() == 0 {
        return None;
    }
    let prompt = quotes::editor_message(&editor.content());
    let label = Label::new(prompt.text().to_owned()).selectable(true);
    Some(quotes::with_copy(bubble(label, cx), move |cx| {
        prompt.copy(cx)
    }))
}

pub(crate) fn pending_bubble(
    text: &str,
    transcript: &Entity<TranscriptPane>,
    cx: &App,
) -> AnyElement {
    let source = SharedString::from(text.to_owned());
    let content = if text.contains("<codevisor-quote ") {
        TranscriptPane::pending_text(source.clone(), transcript).into_any_element()
    } else {
        Label::new(source.clone())
            .selectable(true)
            .into_any_element()
    };
    quotes::copyable(bubble(content, cx), source)
}
