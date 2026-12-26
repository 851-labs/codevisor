use super::{Call, CallLauncher, CallOrigin, CallTarget, OpenChat, Status, VoiceCallCenter};
use desktop_core::Client;
use desktop_ui::{Activate, column, row};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, Icon, tooltip::Tooltip};
use std::sync::Arc;

pub fn toolbar(
    calls: &Entity<VoiceCallCenter>,
    client: Client,
    target: CallTarget,
    enabled: bool,
    cx: &App,
) -> Option<AnyElement> {
    toolbar_with_avatar(calls, client, target, enabled, |_| None, cx)
}

pub fn toolbar_with_avatar(
    calls: &Entity<VoiceCallCenter>,
    client: Client,
    target: CallTarget,
    enabled: bool,
    avatar: impl Fn(&mut App) -> Option<AnyView> + 'static,
    cx: &App,
) -> Option<AnyElement> {
    let launcher = CallLauncher::new(client, target, enabled, None);
    launcher.clone().button(
        calls,
        move |_| Some(launcher.clone()),
        move |_, cx| avatar(cx),
        cx,
    )
}

impl CallLauncher {
    pub fn button(
        self,
        calls: &Entity<VoiceCallCenter>,
        resolve: impl Fn(&App) -> Option<Self> + 'static,
        avatar: impl Fn(&CallTarget, &mut App) -> Option<AnyView> + 'static,
        cx: &App,
    ) -> Option<AnyElement> {
        self.can_start(calls.read(cx))
            .then(|| self.origin.button(calls, resolve, avatar, cx))
    }

    pub fn failure_notice(
        self,
        calls: &Entity<VoiceCallCenter>,
        session: &str,
        resolve: impl Fn(&App) -> Option<Self> + 'static,
        cx: &App,
    ) -> Option<AnyElement> {
        let origin = self.origin;
        if !origin.target.session_id.eq_ignore_ascii_case(session) {
            return None;
        }
        let message = origin.failure(calls.read(cx))?;
        Some(notice(
            calls,
            message,
            move |center, cx| {
                resolve(cx).is_some_and(|current| {
                    origin.matches(&current.origin) && current.origin.failure(center).is_some()
                })
            },
            cx,
        ))
    }
}

impl CallOrigin {
    fn button(
        self,
        calls: &Entity<VoiceCallCenter>,
        resolve: impl Fn(&App) -> Option<CallLauncher> + 'static,
        avatar: impl Fn(&CallTarget, &mut App) -> Option<AnyView> + 'static,
        cx: &App,
    ) -> AnyElement {
        let calls = calls.clone();
        let title = format!("Call {}", self.target.name);
        button("voice.call.start", title, 28., 28.)
            .map(desktop_ui::titlebar_control)
            .child(symbol("phone", 15.))
            .hover(|s| s.bg(cx.theme().muted))
            .on_activate(move |_, _, cx| {
                let Some(current) = self.revalidate(calls.read(cx), resolve(cx)) else {
                    return;
                };
                let portrait = avatar(&current.origin.target, cx);
                calls.update(cx, |this, cx| this.start_with_avatar(current, portrait, cx))
            })
            .into_any_element()
    }
}

pub fn banner(calls: &Entity<VoiceCallCenter>, session_id: &str, cx: &App) -> Option<AnyElement> {
    let (origin, message) = calls.read(cx).failed_call()?;
    origin
        .target
        .session_id
        .eq_ignore_ascii_case(session_id)
        .then(|| notice(calls, message, |_, _| true, cx))
}

pub fn banner_for(
    calls: &Entity<VoiceCallCenter>,
    server_id: &str,
    session_id: &str,
    cx: &App,
) -> Option<AnyElement> {
    let (origin, message) = calls.read(cx).failed_call()?;
    origin
        .target
        .matches(server_id, session_id)
        .then(|| notice(calls, message, |_, _| true, cx))
}

fn notice(
    calls: &Entity<VoiceCallCenter>,
    failure: &Arc<str>,
    current: impl Fn(&VoiceCallCenter, &App) -> bool + 'static,
    cx: &App,
) -> AnyElement {
    let failure = failure.clone();
    let message = SharedString::from(failure.to_string());
    let calls = calls.clone();
    let color = cx.theme().danger;
    row()
        .id("voice.call.failure")
        .role(Role::Alert)
        .aria_label(message.clone())
        .min_w_0()
        .w_full()
        .px(px(8.))
        .py(px(4.))
        .gap(px(8.))
        .rounded(px(12.))
        .text_size(px(12.))
        .text_color(color)
        .bg(color.opacity(0.08))
        .child(handset())
        .child(
            div()
                .flex_1()
                .min_w_0()
                .line_clamp(3)
                .child(message.clone()),
        )
        .tooltip(move |window, cx| Tooltip::new(message.clone()).build(window, cx))
        .child(
            button("voice.call.dismiss", "Dismiss call error", 20., 20.)
                .child(symbol("x", 12.))
                .on_activate(move |_, _, cx| {
                    let center = calls.read(cx);
                    if center.is_current_failure(&failure) && current(center, cx) {
                        calls.update(cx, |this, cx| this.dismiss_failure(cx));
                    }
                }),
        )
        .into_any_element()
}

fn symbol(name: &str, width: f32) -> Icon {
    Icon::default()
        .path(format!("icons/{name}.svg"))
        .size(px(width))
}

fn handset() -> Icon {
    symbol("phone", 15.).transform(Transformation::rotate(Radians(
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
        .role(Role::Button)
        .aria_label(title.clone())
        .accessibility_id(id)
        .tab_index(0)
        .focus_visible(|s| s.border_2().border_color(rgb(0x3984ff)))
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
    fn summary(&self, call: &Call, window: &Window, cx: &mut Context<Self>) -> impl IntoElement {
        let open = OpenChat(call.origin.clone());
        let target = &call.origin.target;
        static DIGITS: std::sync::LazyLock<FontFeatures> = std::sync::LazyLock::new(|| {
            FontFeatures(std::sync::Arc::new(vec![("tnum".into(), 1)]))
        });
        let title = if cfg!(windows) {
            format!(
                "Drag the level bars to move. Click to open {}.",
                target.name
            )
        } else {
            format!("Drag to move. Click to open {}.", target.name)
        };
        let avatar = match (&call.portrait, &self.avatar) {
            (Some(portrait), _) => portrait.clone().into_any_element(),
            (_, Some(render)) => render(target, cx),
            _ => row()
                .justify_center()
                .rounded_full()
                .bg(cx.theme().muted)
                .size(px(36.))
                .child(symbol("phone", 17.))
                .into_any_element(),
        };
        let label = if self.is_reconnecting() {
            "Reconnecting"
        } else {
            call.status().title()
        };
        let status = match call.session.since() {
            Some(since) => format!("{label} · {}", elapsed(since.elapsed().as_secs())),
            None => label.to_owned(),
        };
        row()
            .id("voice.call.open")
            .role(Role::Button)
            .aria_label(format!("Open {}", target.name))
            .aria_description(status.clone())
            .tab_index(0)
            .rounded_full()
            .focus_visible(|s| s.bg(cx.theme().muted))
            .gap(px(8.))
            .cursor_pointer()
            .child(
                div()
                    .size(px(36.))
                    .flex_none()
                    .overflow_hidden()
                    .rounded_full()
                    .child(avatar),
            )
            .child(
                column()
                    .w(px(124.))
                    .gap(px(1.))
                    .child(
                        div()
                            .truncate()
                            .line_height(px(16.))
                            .text_size(px(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(target.name.clone()),
                    )
                    .child(
                        div()
                            .id("voice.call.status")
                            .role(Role::Status)
                            .accessibility_id("voice.call.status")
                            .font_features(DIGITS.clone())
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
                    if delta.x.abs().max(delta.y.abs()) > px(3.) {
                        this.drag = None;
                        window.start_window_move();
                    }
                }
            }))
            .on_activate(cx.listener(move |this, event: &ClickEvent, _, cx| {
                if matches!(event, ClickEvent::Mouse(_)) && this.drag.take().is_none() {
                    return;
                }
                if open.current(this) {
                    cx.emit(open.clone());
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
        let attempt = OpenChat(call.origin.clone());
        let mute = if call.session.since().is_some() {
            mute.on_activate(cx.listener(move |this, _, _, cx| {
                if attempt.current(this) {
                    this.toggle_mute(cx);
                }
            }))
        } else {
            mute.tab_stop(false)
                .a11y_synthetic_children(|tree| disable_mute(tree.parent_node()))
                .opacity(0.45)
                .cursor_default()
        };
        let attempt = OpenChat(call.origin.clone());
        let end = button("voice.call.end", "End call", 48., 32.)
            .bg(cx.theme().red)
            .text_color(white())
            .child(handset())
            .on_activate(cx.listener(move |this, _, _, cx| {
                if attempt.current(this) {
                    this.end(cx);
                }
            }));
        let pill = row()
            .id("voice.call.pill")
            .role(Role::Group)
            .aria_label("Voice call")
            .accessibility_id("voice.call.pill")
            .tab_group()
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

pub(super) fn disable_mute(node: &mut accesskit::Node) {
    node.set_disabled();
    node.clear_actions();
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
        .when(cfg!(windows), |bars| {
            bars.window_control_area(WindowControlArea::Drag)
                .cursor_grab()
        })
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
