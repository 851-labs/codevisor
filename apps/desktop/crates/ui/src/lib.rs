mod activate;
pub mod alert;
mod dimensions;
pub use dimensions::{Dimensions, dimensions};
pub mod browser_sign_in;
pub mod choices;
#[cfg(feature = "clipboard")]
pub mod clipboard;
pub use activate::{ActionButton, Activate, Toggle, focus_ring, keyboard_button};
mod local_network;
pub mod material;
pub use local_network::{LocalNetwork, ServerStatus as LocalNetworkStatus};
#[cfg(target_os = "macos")]
mod native;
pub mod permissions;
mod picker;
#[cfg(feature = "pointer")]
pub mod pointer;
pub mod project_defaults;
pub mod raster;
pub mod section_menu;
pub mod sidebar_drag;
pub mod source;
mod spinner;
mod system_icon;
mod titlebar;
pub mod typography;
pub use spinner::Spinner;
pub use system_icon::{SystemIcon, folder_icon, system_icon};
pub use titlebar::{titlebar, titlebar_control};
#[cfg(all(target_os = "linux", feature = "x11"))]
pub mod x11;
#[cfg(target_os = "macos")]
pub use native::EmbeddedView;
pub use picker::{prompt_for_new_path, prompt_for_paths};

use gpui::{App, Context, Div, SharedString, Styled, Task, div, prelude::*, px};
use gpui_component::{ActiveTheme, Icon, IconNamed};

pub fn prepare_close(_window: &gpui::Window, _cx: &App) -> bool {
    #[cfg(target_os = "macos")]
    native::release(_window, _cx);
    #[cfg(all(target_os = "linux", feature = "x11"))]
    x11::release(_window, _cx);
    true
}

pub fn close_window(window: &mut gpui::Window, cx: &mut App) {
    prepare_close(window, cx);
    window.remove_window();
}

pub fn row() -> Div {
    div().flex().flex_row().items_center()
}

pub fn development_worktree(name: String, fallback: impl IconNamed) -> gpui::Stateful<Div> {
    row()
        .id("dev-instance")
        .role(gpui::Role::Button)
        .aria_label("Switch server")
        .w_full()
        .h(px(30.))
        .flex_none()
        .px(px(10.))
        .rounded(px(8.5))
        .cursor_pointer()
        .bg(gpui::rgb(0xd6b429))
        .text_color(gpui::black())
        .gap(px(8.))
        .child(
            row()
                .w(px(18.))
                .flex_none()
                .justify_center()
                .child(system_icon("ladybug.fill", fallback, 16)),
        )
        .child(
            div()
                .min_w_0()
                .pt(px(2.))
                .truncate()
                .text_ellipsis_middle()
                .child(name),
        )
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
