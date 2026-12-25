mod item;
mod native;
#[cfg(test)]
mod tests;

use anyhow::Result;
use desktop_core::Client;
use gpui::{App, Context, Global, Task, Window};
use gpui_component::{WindowExt, notification::Notification};
use std::{future::Future, path::PathBuf};
use tempfile::TempPath;

struct Pending {
    _task: Task<()>,
}
impl Global for Pending {}

pub fn remote<T: 'static>(
    client: Client,
    url: String,
    name: &str,
    current: impl FnOnce(&T, &Window, &App) -> bool + 'static,
    window: &mut Window,
    cx: &mut Context<T>,
) {
    start(
        name,
        move |dir| item::fetch(client, url, dir),
        current,
        window,
        cx,
    )
}

pub fn start<T: 'static, F>(
    name: &str,
    prepare: impl FnOnce(PathBuf) -> F + Send + 'static,
    current: impl FnOnce(&T, &Window, &App) -> bool + 'static,
    window: &mut Window,
    cx: &mut Context<T>,
) where
    F: Future<Output = Result<TempPath>> + Send + 'static,
{
    if !cx.has_global::<Pending>() {
        App::on_app_quit(cx, |_| {
            native::finish();
            async {}
        })
        .detach();
    }
    let name = crate::transfer::suggested_name(name);
    let task = desktop_ui::run_in(
        window,
        cx,
        item::prepare(name, prepare),
        move |owner, result, window, cx| {
            if !current(owner, window, cx) {
                return;
            }
            if let Err(error) = result.and_then(|item| native::present(item, window)) {
                window.push_notification(
                    Notification::error(error.to_string()).title("Unable to Share"),
                    cx,
                );
            }
        },
    );
    cx.set_global(Pending { _task: task });
}
