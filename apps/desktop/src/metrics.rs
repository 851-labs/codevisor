mod frames;
mod graph;
mod resources;

use desktop_ui::{column, row};
use frames::{Frames, Readout};
use gpui::{
    BoxShadow, Context, Div, FontWeight, Hsla, IntoElement, Render, SharedString, Subscription,
    Task, Text, Window, black, div, point, prelude::*, px, relative, rgb, white,
};
use gpui_component::ActiveTheme;
use resources::Resources;
use std::time::Instant;

pub(crate) struct DebugMetrics {
    start: Instant,
    frames: Frames,
    frame_pending: bool,
    readout: Readout,
    resources: Resources,
    sampling: Option<Task<()>>,
    _visibility: Subscription,
}

impl DebugMetrics {
    pub(crate) fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let visibility = cx.observe_window_visibility(window, |view, visibility, window, cx| {
            view.frames = Frames::default();
            view.readout = Readout::default();
            view.resources = Resources::default();
            view.sampling = visibility.is_visible().then(|| resources::sample(cx));
            view.next_frame(window, cx);
            cx.notify();
        });
        let mut view = Self {
            start: Instant::now(),
            frames: Frames::default(),
            frame_pending: false,
            readout: Readout::default(),
            resources: Resources::default(),
            sampling: window.is_visible().then(|| resources::sample(cx)),
            _visibility: visibility,
        };
        view.next_frame(window, cx);
        view
    }

    fn next_frame(&mut self, window: &Window, cx: &Context<Self>) {
        if self.frame_pending || !window.is_visible() {
            return;
        }
        self.frame_pending = true;
        let weak = cx.weak_entity();
        window.on_next_frame(move |window, cx| {
            let _ = weak.update(cx, |view, cx| {
                view.frame_pending = false;
                if window.is_visible()
                    && let Some(readout) = view.frames.record(view.start.elapsed())
                {
                    view.readout = readout;
                    cx.notify();
                }
                view.next_frame(window, cx);
            });
        });
    }
}

impl Render for DebugMetrics {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let target = window
            .refresh_interval(cx)
            .filter(|interval| !interval.is_zero())
            .map_or(1000. / 60., |interval| interval.as_secs_f64() * 1000.);
        let tint = graph::frame_tint(self.readout.milliseconds, target);
        let mono = cx.theme().mono_font_family.clone();
        panel()
            .child(row().gap(px(6.)).child(graph::gauge()).child(label(
                "Performance",
                11.,
                FontWeight::SEMIBOLD,
                white().opacity(0.72),
            )))
            .child(
                row()
                    .gap(px(8.))
                    .font_family(mono.clone())
                    .child(primary("FPS", format!("{:.1}", self.readout.fps), tint))
                    .child(primary(
                        "FRAME TIME",
                        format!("{:.1} ms", self.readout.milliseconds),
                        tint,
                    )),
            )
            .child(graph::meter(self.readout.bars.clone()))
            .child(div().h(px(1.)).bg(white().opacity(0.12)))
            .child(
                column()
                    .gap(px(12.))
                    .font_family(mono)
                    .child(resource(
                        "CPU",
                        self.resources.cpu_label(),
                        self.resources.cpu_fraction(),
                        rgb(0x32ade6).into(),
                    ))
                    .child(resource(
                        "MEMORY",
                        self.resources.memory_label(),
                        self.resources.memory_fraction(),
                        rgb(0xbf5af2).into(),
                    )),
            )
    }
}

fn panel() -> Div {
    column()
        .absolute()
        .left(px(12.))
        .bottom(px(12.))
        .w(px(320.))
        .p(px(11.))
        .gap(px(12.))
        .rounded(px(10.))
        .bg(black().opacity(0.84))
        .border_1()
        .border_color(white().opacity(0.18))
        .shadow(vec![BoxShadow {
            inset: false,
            color: black().opacity(0.35),
            offset: point(px(0.), px(5.)),
            blur_radius: px(14.),
            spread_radius: px(0.),
        }])
}

fn primary(title: &'static str, value: String, tint: Hsla) -> Div {
    column()
        .flex_1()
        .gap(px(3.))
        .child(caption(title))
        .child(label(value, 19., FontWeight::SEMIBOLD, tint))
}

fn resource(title: &'static str, value: String, fraction: f32, tint: Hsla) -> Div {
    column()
        .gap(px(5.))
        .child(row().justify_between().child(caption(title)).child(label(
            value,
            11.,
            FontWeight::SEMIBOLD,
            white().opacity(0.9),
        )))
        .child(
            div()
                .h(px(4.))
                .rounded_full()
                .bg(white().opacity(0.1))
                .child(
                    div()
                        .h_full()
                        .w(relative(fraction.clamp(0., 1.)))
                        .rounded_full()
                        .bg(tint),
                ),
        )
}

fn caption(title: &'static str) -> Div {
    label(title, 10., FontWeight::BOLD, white().opacity(0.6))
}

fn label(value: impl Into<SharedString>, size: f32, weight: FontWeight, tint: Hsla) -> Div {
    div()
        .text_size(px(size))
        .line_height(px((size * 1.2).round()))
        .font_weight(weight)
        .text_color(tint)
        .whitespace_nowrap()
        .child(Text::new_inaccessible(value.into()))
}
