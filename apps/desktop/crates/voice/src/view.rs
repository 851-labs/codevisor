use super::{Call, CallTarget, OpenChat, Status, VoiceCallCenter};
use desktop_core::Client;
use desktop_ui::{column, row};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, tooltip::Tooltip};

pub fn toolbar(
    calls: &Entity<VoiceCallCenter>,
    client: Client,
    target: CallTarget,
    enabled: bool,
    cx: &App,
) -> Option<AnyElement> {
    if !calls.read(cx).can_start(&target, enabled) {
        return None;
    }
    let calls = calls.clone();
    let title = format!("Call {}", target.name);
    Some(
        button("voice.call.start", title, 28., 28.)
            .child(symbol("phone", 15.))
            .hover(|s| s.bg(cx.theme().muted))
            .on_click(move |_, _, cx| {
                calls.update(cx, |this, cx| {
                    this.start(client.clone(), target.clone(), enabled, cx)
                })
            })
            .into_any_element(),
    )
}

pub fn banner(calls: &Entity<VoiceCallCenter>, session_id: &str, cx: &App) -> Option<AnyElement> {
    let message = calls.read(cx).failure(session_id)?.to_owned();
    let calls = calls.clone();
    let color = cx.theme().danger;
    Some(
        row()
            .w_full()
            .p(px(10.))
            .gap(px(8.))
            .rounded(px(12.))
            .text_size(px(11.))
            .text_color(color)
            .bg(color.opacity(0.08))
            .child(handset())
            .child(div().flex_1().child(message))
            .child(
                button("voice.call.dismiss", "Dismiss", 20., 20.)
                    .child(symbol("x", 12.))
                    .on_click(move |_, _, cx| {
                        calls.update(cx, |this, cx| this.dismiss_failure(cx))
                    }),
            )
            .into_any_element(),
    )
}

fn symbol(name: &str, width: f32) -> Svg {
    svg()
        .path(format!("icons/{name}.svg"))
        .size(px(width))
        .flex_shrink_0()
}

fn handset() -> Svg {
    symbol("phone", 15.).with_transformation(Transformation::rotate(Radians(
        3. * std::f32::consts::FRAC_PI_4,
    )))
}

fn button(
    id: &'static str,
    title: impl Into<SharedString>,
    width: f32,
    height: f32,
) -> Stateful<Div> {
    let title = title.into();
    row()
        .id(id)
        .justify_center()
        .flex_shrink_0()
        .cursor_pointer()
        .rounded_full()
        .w(px(width))
        .h(px(height))
        .tooltip(move |window, cx| Tooltip::new(title.clone()).build(window, cx))
        .active(|style| style.opacity(0.65))
}

impl VoiceCallCenter {
    pub(super) fn show_panel(&mut self, cx: &mut Context<Self>) {
        if self.panel.is_some() {
            return;
        }
        let center = cx.entity();
        cx.defer(move |cx| {
            if center.read(cx).active().is_none() || center.read(cx).panel.is_some() {
                return;
            }
            let home = cx
                .active_window()
                .and_then(|w| w.update(cx, |_, window, _| window.bounds()).ok());
            let bounds = placement(home, center.read(cx).anchor, cx);
            let options = WindowOptions {
                window_bounds: bounds.map(WindowBounds::Windowed),
                titlebar: None,
                focus: false,
                kind: if cfg!(any(target_os = "macos", target_os = "windows")) {
                    WindowKind::PopUp
                } else {
                    WindowKind::Floating
                },
                app_owns_titlebar_drag: true,
                is_resizable: false,
                is_minimizable: false,
                window_background: WindowBackgroundAppearance::Transparent,
                ..Default::default()
            };
            let owner = center.downgrade();
            let opened = cx.open_window(options, move |window, cx| {
                #[cfg(target_os = "macos")]
                configure_mac_panel(window);
                window.set_window_title("Voice call");
                center.update(cx, |this, cx| {
                    if this.active().is_none() || this.panel.is_some() {
                        window.remove_window();
                        return;
                    }
                    this.panel = Some(window.window_handle());
                    cx.observe_window_bounds(window, |this, window, cx| {
                        let origin = window.bounds().origin;
                        if this.anchor != Some(origin) {
                            this.anchor = Some(origin);
                            cx.emit(super::PanelPosition {
                                x: origin.x.into(),
                                y: origin.y.into(),
                            });
                        }
                    })
                    .detach();
                });
                let weak = center.downgrade();
                window.on_window_should_close(cx, move |window, cx| {
                    let _ = weak.update(cx, |this, cx| {
                        if this.panel != Some(window.window_handle()) {
                            return;
                        }
                        this.panel = None;
                        this.end(cx)
                    });
                    true
                });
                center.clone()
            });
            cx.spawn(async move |cx| {
                if let Err(error) = opened.await {
                    let _ = owner.update(cx, |this, cx| this.finish(Some(error.to_string()), cx));
                }
            })
            .detach();
        });
    }

    fn summary(&self, call: &Call, window: &Window, cx: &mut Context<Self>) -> impl IntoElement {
        let title = format!("Drag to move. Click to open {}.", call.target.name);
        let avatar = match &self.avatar {
            Some(render) => render(&call.target, cx),
            None => row()
                .justify_center()
                .rounded_full()
                .bg(cx.theme().muted)
                .size(px(36.))
                .child(symbol("phone", 17.))
                .into_any_element(),
        };
        let mut status = call.status().title().to_string();
        if let Some(live) = &call.live {
            status.push_str(&format!(" · {}", elapsed(live.since.elapsed().as_secs())));
        }
        row()
            .id("voice.call.open")
            .gap(px(8.))
            .cursor_pointer()
            .child(avatar)
            .child(
                column()
                    .w(px(114.))
                    .gap(px(1.))
                    .child(
                        div()
                            .truncate()
                            .line_height(px(16.))
                            .text_size(px(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(call.target.name.clone()),
                    )
                    .child(
                        div()
                            .id("voice.call.status")
                            .whitespace_nowrap()
                            .text_size(px(11.))
                            .line_height(px(14.))
                            .text_color(cx.theme().muted_foreground)
                            .child(status),
                    ),
            )
            .child(bars(call, window, cx))
            .tooltip(move |window, cx| Tooltip::new(title.clone()).build(window, cx))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, event: &MouseDownEvent, _, _| this.drag = Some(event.position)),
            )
            .on_mouse_move(cx.listener(|this, event: &MouseMoveEvent, window, _| {
                if event.dragging()
                    && let Some(start) = this.drag
                {
                    let delta = event.position - start;
                    if delta.x.abs().max(delta.y.abs()) >= px(3.) {
                        this.drag = None;
                        window.start_window_move();
                    }
                }
            }))
            .on_click(cx.listener(|this, _, _, cx| {
                if this.drag.take().is_some()
                    && let Some(target) = this.active()
                {
                    cx.emit(OpenChat {
                        server_id: target.server_id.clone(),
                        session_id: target.session_id.clone(),
                    });
                }
            }))
    }
}

impl Render for VoiceCallCenter {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(call) = self.call() else {
            return div();
        };
        let muted = call.muted();
        let (label, mic) = if muted {
            ("Unmute", "mic-off")
        } else {
            ("Mute", "mic")
        };
        let mute = button("voice.call.mute", label, 32., 32.)
            .bg(cx.theme().muted)
            .when(muted, |b| b.text_color(cx.theme().red))
            .child(symbol(mic, 14.));
        let mute = if call.live.is_some() {
            mute.on_click(cx.listener(|this, _, _, cx| this.toggle_mute(cx)))
        } else {
            mute.opacity(0.45).cursor_default()
        };
        let end = button("voice.call.end", "End call", 48., 32.)
            .bg(cx.theme().red)
            .text_color(white())
            .child(handset())
            .on_click(cx.listener(|this, _, _, cx| this.end(cx)));
        let pill = row()
            .id("voice.call.pill")
            .gap(px(8.))
            .pl(px(8.))
            .pr(px(10.))
            .py(px(8.))
            .rounded_full()
            .bg(cx.theme().popover)
            .text_color(cx.theme().foreground)
            .border_color(cx.theme().border)
            .border(px(0.5))
            .shadow(vec![BoxShadow {
                inset: false,
                color: black().opacity(0.22),
                offset: point(px(0.), px(5.)),
                blur_radius: px(12.),
                spread_radius: px(0.),
            }])
            .child(self.summary(call, window, cx))
            .child(mute)
            .child(end);

        row().justify_center().size_full().child(pill)
    }
}

#[cfg(target_os = "macos")]
fn configure_mac_panel(window: &Window) {
    use objc2_app_kit::{NSFloatingWindowLevel, NSView};
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};

    let Ok(handle) = HasWindowHandle::window_handle(window) else {
        return;
    };
    let RawWindowHandle::AppKit(handle) = handle.as_raw() else {
        return;
    };
    // GPUI supplies a live NSView on the main thread for this window.
    // Only borrow it during setup. The panel itself stays owned by GPUI.
    let view = unsafe { handle.ns_view.cast::<NSView>().as_ref() };
    if let Some(panel) = view.window() {
        panel.setLevel(NSFloatingWindowLevel);
        panel.setHasShadow(false);
        panel.setHidesOnDeactivate(false);
    }
}

fn bars(call: &Call, window: &Window, cx: &App) -> impl IntoElement {
    let (loudness, animating) = call.meter.sample(std::time::Instant::now());
    if animating {
        window.request_animation_frame();
    }
    let color = if call.status() == Status::Speaking {
        cx.theme().warning
    } else if loudness == 0. {
        cx.theme().muted_foreground.opacity(0.5)
    } else {
        cx.theme().primary
    };
    row()
        .h(px(18.))
        .gap(px(2.5))
        .px(px(4.))
        .children([0.45, 0.8, 1., 0.7, 0.4].map(|weight| {
            div()
                .rounded_full()
                .w(px(3.))
                .h(px(3. + 15. * loudness * weight))
                .bg(color)
        }))
}

fn elapsed(seconds: u64) -> String {
    if seconds >= 3600 {
        format!(
            "{}:{:02}:{:02}",
            seconds / 3600,
            seconds / 60 % 60,
            seconds % 60
        )
    } else {
        format!("{}:{:02}", seconds / 60, seconds % 60)
    }
}

fn placement(
    home: Option<Bounds<Pixels>>,
    anchor: Option<Point<Pixels>>,
    cx: &App,
) -> Option<Bounds<Pixels>> {
    let size = size(px(372.), px(101.));
    let home = home.or_else(|| cx.primary_display().map(|display| display.visible_bounds()))?;
    let mut origin = anchor.unwrap_or_else(|| {
        point(
            home.center().x - size.width / 2.,
            home.bottom() - size.height - px(40.),
        )
    });
    let screen = cx
        .displays()
        .into_iter()
        .find(|screen| screen.bounds().contains(&origin))
        .or_else(|| cx.primary_display())?
        .visible_bounds();
    origin.x = origin.x.min(screen.right() - size.width).max(screen.left());
    origin.y = origin
        .y
        .min(screen.bottom() - size.height)
        .max(screen.top());
    Some(Bounds::new(origin, size))
}

#[cfg(test)]
mod tests {
    #[test]
    fn timer_rolls_into_hours() {
        for (seconds, label) in [
            (0, "0:00"),
            (61, "1:01"),
            (3599, "59:59"),
            (3600, "1:00:00"),
        ] {
            assert_eq!(super::elapsed(seconds), label);
        }
    }
}
