use super::{Desk, commands::Command, menu};
use desktop_browser::BrowserPane;
use desktop_transcript::TranscriptPane;
use gpui::{
    AnyWindowHandle, Bounds, Context, Entity, FocusHandle, Window, WindowBounds, WindowOptions,
    div, prelude::*, px, size,
};
use gpui_component::Root;

pub(super) struct Lease(Option<AnyWindowHandle>);

impl Lease {
    pub(super) fn handle(&self) -> Option<AnyWindowHandle> {
        self.0
    }

    pub(super) fn open(
        title: String,
        dimensions: (f32, f32),
        host: &mut Window,
        cx: &mut Context<Desk>,
        build: impl FnOnce(&mut Window, &mut Context<Secondary>) -> Body + 'static,
        finished: impl Fn(&mut Desk, bool, &mut Window, &mut Context<Desk>) + Clone + 'static,
    ) -> Entity<Self> {
        let lease = cx.new(|cx: &mut Context<Self>| {
            cx.on_release(|slot, cx| {
                if let Some(secondary) = slot.0.take() {
                    cx.defer(move |cx| {
                        let _ = secondary
                            .update(cx, |_, window, cx| desktop_ui::close_window(window, cx));
                    });
                }
            })
            .detach();
            Self(None)
        });
        let slot = lease.downgrade();
        let opener = host.window_handle();
        let desk = cx.weak_entity();
        let closed = finished.clone();
        let bounds = Bounds::centered(None, size(px(dimensions.0), px(dimensions.1)), cx);
        let opened = cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_min_size: Some(size(px(420.), px(300.))),
                app_id: Some("dev.codevisor.desktop.alpha".into()),
                ..Default::default()
            },
            move |window, cx| {
                let secondary = window.window_handle();
                window
                    .on_window_should_close(cx, |window, cx| desktop_ui::prepare_close(window, cx));
                let child = cx.new(|cx| {
                    let focus = cx.focus_handle();
                    let active = slot
                        .update(cx, |entry, _| entry.0 = Some(secondary))
                        .is_ok();
                    if !active {
                        window.remove_window();
                        return Secondary {
                            opener,
                            focus,
                            body: None,
                        };
                    }
                    window.set_window_title(&title);
                    focus.focus(window, cx);
                    cx.observe_window_activation(window, |_, _, cx| cx.notify())
                        .detach();
                    cx.on_release(move |_, cx| {
                        if slot.update(cx, |entry, _| entry.0.take()).ok().flatten()
                            != Some(secondary)
                        {
                            return;
                        }
                        cx.defer(move |cx| {
                            if slot.upgrade().is_none() {
                                return;
                            }
                            let _ = opener.update(cx, |_, window, cx| {
                                let _ = desk.update(cx, |desk, cx| closed(desk, true, window, cx));
                            });
                        });
                    })
                    .detach();
                    Secondary {
                        opener,
                        focus,
                        body: Some(build(window, cx)),
                    }
                });
                cx.new(|cx| Root::new(child, window, cx))
            },
        );
        let slot = lease.downgrade();
        cx.spawn_in(host, async move |weak, cx| {
            if let Ok(handle) = opened.await {
                if slot.upgrade().is_some() {
                    let _ = handle.update(cx, |_, window, _| window.activate_window());
                }
            } else if slot.upgrade().is_some() {
                let _ = cx.update(|window, cx| {
                    let _ = weak.update(cx, |desk, cx| finished(desk, false, window, cx));
                });
            }
        })
        .detach();
        lease
    }
}

pub(super) enum Body {
    Browser(Entity<BrowserPane>),
    Transcript(Entity<TranscriptPane>),
    #[cfg(feature = "screen")]
    Desktop(Entity<desktop_screen::ScreenPane>),
}

pub(super) struct Secondary {
    opener: AnyWindowHandle,
    focus: FocusHandle,
    body: Option<Body>,
}

impl Secondary {
    fn perform(&mut self, command: &Command, window: &mut Window, cx: &mut Context<Self>) {
        match (command, self.body.as_ref()) {
            (Command::Close, _) => desktop_ui::close_window(window, cx),
            (Command::Find, Some(Body::Browser(view))) => {
                view.update(cx, |pane, cx| pane.find(window, cx))
            }
            (Command::Find, Some(Body::Transcript(view))) => {
                view.update(cx, |pane, cx| pane.find(window, cx))
            }
            (Command::FindNext | Command::FindPrevious, Some(Body::Transcript(view))) => view
                .update(cx, |pane, cx| {
                    pane.find_next(*command == Command::FindNext, window, cx)
                }),
            (Command::Settings | Command::Account | Command::ShowSettings(_), _) => {
                let _ = self.opener.update(cx, |_, main, cx| {
                    main.activate_window();
                    main.dispatch_action(Box::new(*command), cx);
                });
            }
            _ => {}
        }
    }
}

impl Render for Secondary {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (menu, content) = match &self.body {
            Some(Body::Browser(view)) => (
                menu::State::browser_window(|cmd| view.read(cx).can_execute(cmd)),
                view.clone().into_any_element(),
            ),
            #[cfg(feature = "screen")]
            Some(Body::Desktop(view)) => (
                menu::State::desktop_window(),
                view.clone().into_any_element(),
            ),
            Some(Body::Transcript(view)) => (
                menu::State::transcript_window(),
                view.clone().into_any_element(),
            ),
            None => return div(),
        };
        desktop_ui::column()
            .size_full()
            .track_focus(&self.focus)
            .key_context(menu.key_context())
            .children(menu.render(window, cx))
            .on_action(cx.listener(Self::perform))
            .on_action(|_: &menu::Minimize, w, _| w.minimize_window())
            .on_action(|_: &menu::Zoom, w, _| w.zoom_window())
            .on_action(|_: &menu::FullScreen, w, _| w.toggle_fullscreen())
            .child(div().min_h_0().flex_1().w_full().child(content))
    }
}
