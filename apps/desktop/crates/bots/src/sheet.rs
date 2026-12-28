use desktop_ui::{column, material, row};
use gpui::{
    App, Context, DismissEvent, Div, Entity, EventEmitter, FocusHandle, FontWeight, Pixels, Render,
    Role, SharedString, Window, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Disableable, Sizable, WindowExt,
    button::{Button, ButtonVariants},
    input::{InputEvent, InputState},
};
use std::cell::Cell;

pub(crate) trait Sheet: Render + EventEmitter<DismissEvent> {
    const WIDTH: f32 = 460.;

    fn nested_height(_window: &Window) -> Option<Pixels> {
        None
    }

    fn focus(&self, _cx: &App) -> Option<FocusHandle> {
        None
    }

    fn present_child<T: Sheet>(&self, child: &Entity<T>, window: &mut Window, cx: &mut App) {
        if let Some(focus) = self.focus(cx) {
            focus.focus(window, cx);
        }
        present(child, window, cx);
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>);

    fn cancel(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        cx.emit(DismissEvent);
    }
}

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
        let dialog = match T::nested_height(window) {
            Some(height) => dialog
                .margin_top(((window.viewport_size().height - height) / 2. - px(16.)).max(px(0.))),
            None => dialog.centered(),
        };
        dialog
            .w(px(T::WIDTH))
            .rounded(px(16.))
            .border_0()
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
        .line_height(px(19.))
        .text_center()
        .child(text.into())
}

pub(crate) fn card(cx: &App) -> Div {
    column()
        .w_full()
        .flex_none()
        .px(px(10.))
        .rounded(px(12.))
        .bg(material::label(cx).opacity(if cx.theme().is_dark() { 0.03 } else { 0.035 }))
}

pub(crate) fn field(label: impl Into<SharedString>) -> Div {
    row()
        .w_full()
        .flex_none()
        .min_h(px(38.))
        .gap(px(10.))
        .justify_between()
        .child(div().flex_shrink_0().child(label.into()))
}

pub(crate) fn divider(cx: &App) -> Div {
    div().w_full().h(px(1.)).bg(cx.theme().border)
}

pub(crate) fn field_divider(cx: &App) -> Div {
    div()
        .w_full()
        .h(px(1.))
        .mt(px(-1.))
        .bg(material::label(cx).opacity(0.05))
}

pub(crate) fn section(title: &'static str) -> Div {
    column().w_full().flex_none().gap(px(10.)).child(
        div()
            .id(format!("section-{title}"))
            .role(Role::Heading)
            .aria_label(title)
            .pl(px(10.))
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

pub(crate) fn action_color() -> gpui::Hsla {
    gpui::rgb(0x007aff).into()
}

pub(crate) fn pill(button: Button, width: f32, primary: bool, cx: &App) -> Button {
    let ink = material::label(cx);
    button
        .large()
        .min_w(px(width))
        .h(px(28.))
        .px(px(10.))
        .py_0()
        .border_0()
        .rounded_full()
        .shadow_none()
        .map(|button| {
            if primary {
                button
                    .primary()
                    .bg(action_color())
                    .text_color(gpui::white())
            } else {
                button
                    .ghost()
                    .bg(ink.opacity(if cx.theme().is_dark() { 0.07 } else { 0.06 }))
            }
        })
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
            pill(Button::new("cancel").label("Cancel"), 70., false, cx)
                .disabled(busy)
                .on_click(cx.listener(|sheet, _, window, cx| sheet.cancel(window, cx))),
        )
        .child(
            pill(Button::new("submit").label(label), 69., true, cx)
                .when(!enabled && !busy, |b| {
                    b.bg(material::label(cx).opacity(0.04))
                        .text_color(material::label(cx).opacity(0.25))
                })
                .disabled(!enabled || busy)
                .loading(busy)
                .on_click(cx.listener(|sheet, _, window, cx| sheet.submit(window, cx))),
        )
}

#[cfg(all(test, feature = "ui-frames"))]
mod tests;
