#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

mod appearance;
mod controls;
mod desk;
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

#[tokio::main(worker_threads = 3)]
async fn main() -> Result<()> {
    let (profile, writer) = Profile::load()?;
    let app = gpui_platform::application().with_assets(gpui_kit_assets::AllAssets);
    let (sender, callbacks) = tokio::sync::mpsc::channel(8);
    app.on_open_urls(move |urls| {
        for url in urls {
            let _ = sender.try_send(url);
        }
    });
    app.run(move |cx| open(profile, callbacks, cx));
    writer.finish().await;
    Ok(())
}

fn open(profile: Profile, callbacks: tokio::sync::mpsc::Receiver<String>, cx: &mut App) {
    gpui_component::init(cx);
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
