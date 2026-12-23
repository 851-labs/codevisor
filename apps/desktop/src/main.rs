#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

mod appearance;
mod confirm;
mod controls;
mod desk;
mod drafts;
mod launch;
mod layout;
mod overlay;
mod picker;
mod profile;
mod shell;

use anyhow::Result;
use gpui::{
    App, Bounds, TitlebarOptions, WindowBounds, WindowOptions, point, prelude::*, px, size,
};
use gpui_component::Root;
use profile::Profile;
use shell::Shell;

fn main() -> Result<()> {
    with_io(run_app)
}

// GPUI owns this thread until the last window closes. Running it inside a
// Tokio task would share one cooperative poll budget across every UI event.
// Once exhausted, even ready receivers continually wake without progressing.
fn with_io<F: Future<Output = ()>>(run: impl FnOnce() -> Result<F>) -> Result<()> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(3)
        .enable_all()
        .build()?;
    let shutdown = {
        let _context = runtime.enter();
        run()?
    };
    runtime.block_on(shutdown);
    Ok(())
}

fn run_app() -> Result<impl Future<Output = ()>> {
    let (profile, writer) = Profile::load()?;
    let app = gpui_platform::application().with_assets(gpui_kit_assets::AllAssets);
    let (sender, callbacks) = tokio::sync::mpsc::channel(8);
    app.on_open_urls(move |urls| {
        for url in urls {
            let _ = sender.try_send(url);
        }
    });
    app.run(move |cx| open(profile, callbacks, cx));
    Ok(writer.finish())
}

fn open(profile: Profile, callbacks: tokio::sync::mpsc::Receiver<String>, cx: &mut App) {
    gpui_component::init(cx);
    desk::menu::install(cx);
    appearance::set(&profile.preferences.settings.theme, cx);
    cx.on_window_closed(|cx, _| {
        if cx.windows().is_empty() {
            cx.quit()
        }
    })
    .detach();
    let options = WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
            None,
            size(px(1280.), px(820.)),
            cx,
        ))),
        window_min_size: Some(size(px(480.), px(600.))),
        app_id: Some("dev.codevisor.desktop.alpha".into()),
        titlebar: Some(TitlebarOptions {
            title: Some("Codevisor Rust Alpha".into()),
            appears_transparent: cfg!(target_os = "macos"),
            traffic_light_position: Some(point(px(18.), px(18.))),
        }),
        ..Default::default()
    };
    let opened = cx.open_window(options, move |window, cx| {
        let shell = cx.new(|cx| Shell::new(profile, callbacks, window, cx));
        cx.new(|cx| Root::new(shell, window, cx))
    });
    cx.spawn(async move |cx| {
        let result = opened.await;
        cx.update(|cx| match result {
            Ok(_) => cx.activate(true),
            Err(error) => {
                eprintln!("Unable to open Codevisor Rust Alpha. {error:#}");
                cx.quit();
            }
        });
    })
    .detach();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::task::{Context, Poll, Waker};

    #[test]
    fn ui_thread_can_receive_events_across_many_tokio_poll_budgets() -> Result<()> {
        with_io(|| {
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let mut cx = Context::from_waker(Waker::noop());
            for index in 0..4096 {
                tx.send(index)?;
                assert_eq!(rx.poll_recv(&mut cx), Poll::Ready(Some(index)));
            }
            let worker = desktop_core::spawn(async { 42 });
            Ok(async move {
                assert_eq!(worker.await.unwrap(), 42);
            })
        })
    }
}
