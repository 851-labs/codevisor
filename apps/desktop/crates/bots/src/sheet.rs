use desktop_ui::{column, row};
use gpui::{
    App, Context, DismissEvent, Div, Entity, EventEmitter, FocusHandle, FontWeight, Render,
    SharedString, Window, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Disableable, WindowExt,
    button::{Button, ButtonVariants},
    input::{InputEvent, InputState},
};
use std::cell::Cell;

pub(crate) trait Sheet: Render + EventEmitter<DismissEvent> {
    const WIDTH: f32 = 460.;

    fn focus(&self, _cx: &App) -> Option<FocusHandle> {
        None
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>);

    fn cancel(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        cx.emit(DismissEvent);
    }
}

/// Keep one entity per opening. A completion always dismisses its own sheet,
/// even when a second sheet has appeared above it.
pub(crate) fn present<T: Sheet>(sheet: &Entity<T>, window: &mut Window, cx: &mut App) {
    let first = Cell::new(true);
    let view = sheet.clone();
    let id = window.open_dialog(cx, move |dialog, window, cx| {
        if first.replace(false)
            && let Some(focus) = view.read(cx).focus(cx)
        {
            focus.focus(window, cx);
        }
        let submit = view.clone();
        let cancel = view.clone();
        dialog
            .centered()
            .w(px(T::WIDTH))
            .p_0()
            .close_button(false)
            .overlay_closable(false)
            .on_ok(move |_, window, cx| {
                submit.update(cx, |sheet, cx| sheet.submit(window, cx));
                false
            })
            .on_cancel(move |_, window, cx| {
                cancel.update(cx, |sheet, cx| sheet.cancel(window, cx));
                false
            })
            .child(view.clone())
    });
    sheet.update(cx, |_, cx| {
        cx.subscribe_in(sheet, window, move |_, _, _: &DismissEvent, window, cx| {
            window.close_dialog_by_id(id, cx);
        })
        .detach();
    });
}

pub(crate) fn input<T: 'static>(
    value: &str,
    placeholder: &'static str,
    window: &mut Window,
    cx: &mut Context<T>,
) -> Entity<InputState> {
    let input = cx.new(|cx| {
        InputState::new(window, cx)
            .placeholder(placeholder)
            .default_value(value.to_owned())
    });
    cx.subscribe(&input, |_, _, event, cx| {
        if matches!(event, InputEvent::Change) {
            cx.notify();
        }
    })
    .detach();
    input
}

pub(crate) fn body() -> Div {
    column()
        .w_full()
        .flex_shrink_0()
        .p(px(24.))
        .gap(px(20.))
        .text_size(px(13.))
}

pub(crate) fn title(text: impl Into<SharedString>) -> Div {
    div()
        .font_weight(FontWeight::SEMIBOLD)
        .text_size(px(15.))
        .text_center()
        .child(text.into())
}

pub(crate) fn card(cx: &App) -> Div {
    column()
        .w_full()
        .px(px(12.))
        .py(px(3.))
        .rounded(px(10.))
        .bg(cx.theme().muted.opacity(0.45))
        .border_1()
        .border_color(cx.theme().border)
}

pub(crate) fn field(label: impl Into<SharedString>) -> Div {
    row()
        .w_full()
        .min_h(px(38.))
        .gap(px(10.))
        .justify_between()
        .child(div().flex_shrink_0().child(label.into()))
}

pub(crate) fn divider(cx: &App) -> Div {
    div().w_full().h(px(1.)).bg(cx.theme().border)
}

pub(crate) fn section(title: &'static str) -> Div {
    column().gap(px(6.)).child(
        div()
            .pl(px(1.))
            .font_weight(FontWeight::SEMIBOLD)
            .child(title),
    )
}

pub(crate) fn error(message: impl Into<SharedString>, cx: &App) -> Div {
    div()
        .text_size(px(12.))
        .text_color(cx.theme().danger)
        .child(message.into())
}

pub(crate) fn buttons<T: Sheet>(
    label: &'static str,
    enabled: bool,
    busy: bool,
    cx: &Context<T>,
) -> Div {
    row()
        .w_full()
        .justify_between()
        .child(
            Button::new("cancel")
                .label("Cancel")
                .min_w(px(72.))
                .disabled(busy)
                .on_click(cx.listener(|sheet, _, window, cx| sheet.cancel(window, cx))),
        )
        .child(
            Button::new("submit")
                .label(label)
                .min_w(px(72.))
                .primary()
                .disabled(!enabled || busy)
                .loading(busy)
                .on_click(cx.listener(|sheet, _, window, cx| sheet.submit(window, cx))),
        )
}
