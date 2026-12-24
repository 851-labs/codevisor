use super::{Desk, ScreenPane};
use crate::desk::secondary::{Body, Lease};
use desktop_screen::ScreenEvent;
use gpui::{Context, Entity, Focusable, WeakEntity, Window, prelude::*};
use std::{cell::OnceCell, rc::Rc};
use uuid::Uuid;

pub(in crate::desk) struct DesktopWindow {
    lease: Entity<Lease>,
    screen: Rc<OnceCell<WeakEntity<ScreenPane>>>,
}

impl DesktopWindow {
    pub(super) fn contains(&self, screen: &Entity<ScreenPane>) -> bool {
        self.screen.get().and_then(WeakEntity::upgrade).as_ref() == Some(screen)
    }
}

impl Desk {
    pub(in crate::desk) fn open_desktop(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if !self.client.is_remote() || self.offline.is_some() || self.machine.machine_id.is_none() {
            self.notice = Some("Connect to a remote machine to open its desktop.".into());
            cx.notify();
            return;
        }
        if let Some(desktop) = &self.desktop_window {
            if let Some(handle) = desktop.lease.read(cx).handle() {
                let _ = handle.update(cx, |_, window, _| window.activate_window());
            }
            return;
        }
        let machine = self.machine.name.clone();
        let client = self.client.clone();
        let screen = Rc::new(OnceCell::new());
        let mounted = screen.clone();
        let desk = cx.weak_entity();
        let host = w.window_handle();
        let lease = Lease::open(
            format!("{machine} – Desktop"),
            (1240., 810.),
            w,
            cx,
            move |window, cx| {
                let view = cx.new(|cx| {
                    ScreenPane::new(client, Uuid::new_v4().to_string(), false, None, window, cx)
                });
                let _ = mounted.set(view.downgrade());
                cx.subscribe_in(
                    &view,
                    window,
                    move |_, screen, event: &ScreenEvent, window, cx| match event {
                        ScreenEvent::Close => desktop_ui::close_window(window, cx),
                        ScreenEvent::Title(title) => {
                            window.set_window_title(&format!("{machine} – {title}"))
                        }
                        ScreenEvent::Metadata(_) => (),
                        ScreenEvent::Setup { command } => {
                            let _ = host.update(cx, |_, w, cx| {
                                let _ = desk.update(cx, |desk, cx| {
                                    if !desk.owns_screen(screen) {
                                        return;
                                    }
                                    w.activate_window();
                                    desk.setup_screen(screen, command.as_deref(), w, cx);
                                });
                            });
                        }
                    },
                )
                .detach();
                view.read(cx).focus_handle(cx).focus(window, cx);
                Body::Desktop(view)
            },
            |desk, closed, _, cx| {
                desk.desktop_window = None;
                if !closed {
                    desk.notice = Some("Couldn’t open this machine’s desktop.".into());
                    cx.notify();
                }
            },
        );
        self.desktop_window = Some(DesktopWindow { lease, screen });
    }
}
