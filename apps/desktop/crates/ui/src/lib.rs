use gpui::{App, Context, Div, SharedString, Styled, Task, div, prelude::*, px};
use gpui_component::{ActiveTheme, Icon, IconNamed};

pub fn row() -> Div {
    div().flex().flex_row().items_center()
}

pub fn column() -> Div {
    div().flex().flex_col()
}

pub fn muted(text: impl Into<SharedString>, cx: &App) -> Div {
    div()
        .text_color(cx.theme().muted_foreground)
        .child(text.into())
}

pub fn icon(name: impl IconNamed, size: f32) -> Icon {
    Icon::new(name).size(px(size))
}

pub fn run<T: 'static, U: Send + 'static>(
    cx: &mut Context<T>,
    work: impl Future<Output = anyhow::Result<U>> + Send + 'static,
    finish: impl FnOnce(&mut T, anyhow::Result<U>, &mut Context<T>) + 'static,
) -> Task<()> {
    cx.spawn(async move |weak, cx| {
        let result = desktop_core::background(work).await;
        let _ = weak.update(cx, |this, cx| {
            finish(this, result, cx);
            cx.notify();
        });
    })
}

pub fn run_in<T: 'static, U: Send + 'static>(
    window: &gpui::Window,
    cx: &mut Context<T>,
    work: impl Future<Output = anyhow::Result<U>> + Send + 'static,
    finish: impl FnOnce(&mut T, anyhow::Result<U>, &mut gpui::Window, &mut Context<T>) + 'static,
) -> Task<()> {
    cx.spawn_in(window, async move |weak, cx| {
        let result = desktop_core::background(work).await;
        let _ = cx.update(|window, cx| {
            let _ = weak.update(cx, |this, cx| {
                finish(this, result, window, cx);
                cx.notify();
            });
        });
    })
}
