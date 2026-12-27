use crate::{
    appearance, desk,
    profile::{Profile, Writer},
    shell::{self, Shell},
};
use anyhow::Result;
use desktop_onboarding::{Recovery, RecoveryEvent};
use gpui::{App, Context, TitlebarOptions, Window, WindowOptions, point, prelude::*, px};
use gpui_component::Root;
use std::{cell::Cell, rc::Rc};
use tokio::sync::mpsc;

#[cfg(target_os = "macos")]
mod activation;
#[cfg(all(
    debug_assertions,
    feature = "ui-frames",
    any(target_os = "macos", target_os = "linux")
))]
pub(crate) mod frame;
mod previews;

pub(crate) fn traffic_light_position() -> gpui::Point<gpui::Pixels> {
    let inset = px((appearance::TITLEBAR_HEIGHT - 14.) / 2.);
    point(inset, inset)
}

struct Startup {
    #[cfg(target_os = "macos")]
    activation: activation::Owner,
    callbacks: mpsc::Receiver<String>,
    #[cfg(any(target_os = "linux", windows))]
    sender: mpsc::Sender<String>,
    writer: Rc<Cell<Option<Writer>>>,
}

fn load() -> Result<(Profile, Writer)> {
    Profile::location().and_then(Profile::open)
}

pub(super) fn run() -> Option<Writer> {
    let loaded = load();
    #[cfg(target_os = "macos")]
    let activation = activation::prepare(&loaded)?;
    #[cfg(any(target_os = "linux", windows))]
    if let Err(error) = &loaded
        && matches!(
            error.downcast_ref::<std::fs::TryLockError>(),
            Some(std::fs::TryLockError::WouldBlock)
        )
        && let Ok(directory) = Profile::location()
        && let Ok(target) = callback_target(&directory)
        && tokio::runtime::Handle::current()
            .block_on(target.activate())
            .is_ok()
    {
        return None;
    }
    let tray = loaded
        .as_ref()
        .is_ok_and(|(profile, _)| profile.preferences.settings.menu_bar_mode);
    let app = gpui_platform::application()
        .with_assets(gpui_kit_assets::AllAssets)
        .with_quit_mode(gpui::QuitMode::Explicit);
    #[cfg(target_os = "linux")]
    let app = app.with_windowing(desktop_ui::x11::windowing());
    #[cfg(target_os = "macos")]
    let app = if tray {
        app.with_windowing(gpui::WindowingRequest::Headless)
    } else {
        app
    };
    app.on_reopen(shell::tray::reopen);
    let writer = Rc::new(Cell::new(None));
    let (sender, callbacks) = mpsc::channel(8);
    let startup = Startup {
        #[cfg(target_os = "macos")]
        activation,
        callbacks,
        #[cfg(any(target_os = "linux", windows))]
        sender: sender.clone(),
        writer: writer.clone(),
    };
    app.on_open_urls(move |urls| {
        for url in urls {
            let _ = sender.try_send(url);
        }
    });
    app.run(move |cx| {
        gpui_component::init(cx);
        dimensions::install(cx);
        previews::install(cx);
        #[cfg(target_os = "linux")]
        crate::confirm::prompt::install(cx);
        desk::menu::install(cx);
        let theme = loaded
            .as_ref()
            .map(|(p, _)| p.preferences.settings.theme.as_str())
            .unwrap_or("system");
        appearance::set(theme, cx);
        startup.open(loaded, tray, cx);
    });
    writer.take()
}

#[cfg(any(target_os = "linux", windows))]
fn callback_target(profile: &std::path::Path) -> std::io::Result<desktop_callbacks::Callbacks> {
    use desktop_callbacks::Callbacks;
    match std::env::var_os("CODEVISOR_DESKTOP_REPO") {
        Some(repo) => Callbacks::worktree(repo.as_ref(), profile),
        None => Callbacks::bundled(profile),
    }
}

#[cfg(any(target_os = "linux", windows))]
fn listen(profile: &std::path::Path, sender: tokio::sync::mpsc::Sender<String>, cx: &mut App) {
    use desktop_ui::browser_sign_in;
    let Ok((target, listener)) =
        callback_target(profile).and_then(|t| t.bind().map(|listener| (t, listener)))
    else {
        browser_sign_in::install(None, cx);
        return;
    };
    browser_sign_in::install(Some(target), cx);
    let (activate, mut incoming) = tokio::sync::mpsc::channel(8);
    cx.spawn(async move |cx| {
        while incoming.recv().await.is_some() {
            cx.update(shell::tray::reopen);
        }
    })
    .detach();
    cx.spawn(async move |cx| {
        if desktop_core::background(async move {
            Ok(listener.run_with_activation(sender, activate).await?)
        })
        .await
        .is_err()
        {
            cx.update(browser_sign_in::disconnected);
        }
    })
    .detach();
}

mod dimensions;

impl Startup {
    fn open(self, loaded: Result<(Profile, Writer)>, tray: bool, cx: &mut App) {
        let frame = loaded
            .as_ref()
            .ok()
            .and_then(|(profile, _)| profile.preferences.main_window);
        let options = WindowOptions {
            app_owns_titlebar_drag: cfg!(target_os = "macos"),
            show: !tray || cfg!(target_os = "linux"),
            focus: !tray,
            app_id: Some("dev.codevisor.desktop.alpha".into()),
            titlebar: Some(TitlebarOptions {
                title: Some("Codevisor Rust Alpha".into()),
                appears_transparent: cfg!(target_os = "macos"),
                traffic_light_position: Some(traffic_light_position()),
            }),
            ..crate::profile::window::options(frame, cx)
        };
        #[cfg(target_os = "linux")]
        let saved = frame.and(options.window_bounds);
        #[cfg(target_os = "linux")]
        let options = WindowOptions {
            window_bounds: options
                .window_bounds
                .map(|bounds| gpui::WindowBounds::Windowed(bounds.get_bounds())),
            ..options
        };
        let opened = cx.open_window(options, move |window, cx| {
            #[cfg(target_os = "linux")]
            if let Some(bounds) = saved {
                desktop_status::restore_after_map(window, bounds);
            }
            cx.new(|cx| match loaded {
                Ok((profile, writer)) => self.shell(profile, writer, window, cx),
                Err(error) => self.recover(error, window, cx),
            })
        });
        cx.spawn(async move |cx| {
            let result = opened.await;
            cx.update(|cx| match result {
                Ok(_) if !tray => cx.activate(true),
                Ok(_) => {}
                Err(error) => {
                    eprintln!("Unable to open Codevisor Rust Alpha. {error:#}");
                    cx.quit();
                }
            });
        })
        .detach();
    }

    fn shell(
        self,
        profile: Profile,
        writer: Writer,
        window: &mut Window,
        cx: &mut Context<Root>,
    ) -> Root {
        self.writer.set(Some(writer));
        #[cfg(target_os = "macos")]
        {
            self.activation.listen(&profile, cx);
            let pending = self.writer;
            App::on_app_quit(cx, move |_| {
                let writer = pending.take();
                async move {
                    if let Some(writer) = writer {
                        writer.finish().await;
                    }
                }
            })
            .detach();
        }
        #[cfg(any(target_os = "linux", windows))]
        listen(&profile.dir, self.sender, cx);
        let shell = cx.new(|cx| Shell::new(profile, self.callbacks, window, cx));
        Root::new(shell, window, cx)
    }

    fn recover(self, error: anyhow::Error, window: &mut Window, cx: &mut Context<Root>) -> Root {
        let path = Profile::location()
            .ok()
            .filter(|path| path.is_absolute() && path.is_dir());
        let recovery = cx.new(|cx| Recovery::new(&error, cx).can_open_profile(path.is_some()));
        let handle = window.window_handle();
        let owner = recovery.downgrade();
        App::on_action(cx, move |_: &desk::menu::Quit, cx| {
            if owner.upgrade().is_some() {
                cx.defer(move |cx| {
                    let _ = handle.update(cx, |_, w, cx| desktop_ui::close_window(w, cx));
                    cx.quit();
                });
            }
        });
        window.on_window_should_close(cx, |w, cx| {
            cx.defer(|cx| cx.quit());
            desktop_ui::prepare_close(w, cx)
        });
        let mut startup = Some(self);
        cx.subscribe_in(
            &recovery,
            window,
            move |_, pane, event, window, cx| match event {
                RecoveryEvent::OpenProfile => {
                    if let Some(path) = &path {
                        cx.reveal_path(path);
                    }
                }
                RecoveryEvent::Quit => {
                    desktop_ui::close_window(window, cx);
                    cx.defer(|cx| cx.quit());
                }
                RecoveryEvent::Retry => match load() {
                    Ok((profile, writer)) => {
                        if let Some(startup) = startup.take() {
                            appearance::set(&profile.preferences.settings.theme, cx);
                            window.replace_root(cx, |window, cx| {
                                startup.shell(profile, writer, window, cx)
                            });
                        }
                    }
                    Err(error) => pane.update(cx, |pane, cx| pane.retry_failed(&error, cx)),
                },
            },
        )
        .detach();
        Root::new(recovery, window, cx)
    }
}
