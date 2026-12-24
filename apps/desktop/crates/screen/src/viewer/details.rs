use crate::{ScreenEvent, ScreenPane, view::item};
use desktop_ui::{column, muted, row};
use gpui::{prelude::*, *};
use gpui_component::ActiveTheme;

impl ScreenPane {
    pub(super) fn details(&self, cx: &mut Context<Self>) -> Div {
        let stats = &self.view.metrics;
        let native = self.view.provider == "v2";
        let engine = if native { "v2 · QUIC" } else { "VNC" };
        let mut connection = card(cx)
            .child(readout("Engine", engine, cx))
            .child(readout("Route", stats.route, cx))
            .when_some(stats.rtt, |c, rtt| {
                c.child(readout(
                    "Round trip",
                    format!("{:.1} ms", rtt.as_secs_f64() * 1000.),
                    cx,
                ))
            })
            .child(readout(
                "Receiving",
                format!("{:.2} Mbps", stats.bps / 1e6),
                cx,
            ))
            .when_some(stats.link_bps, |c, rate| {
                c.child(readout(
                    "Estimated bandwidth",
                    format!("{:.1} Mbps", rate / 1e6),
                    cx,
                ))
            });
        if native {
            connection = connection.child(readout(
                "Recovery",
                format!(
                    "{:.1}% loss · {} NACK · {} FEC · {} skipped",
                    stats.loss, stats.nacks, stats.recovered, stats.skipped
                ),
                cx,
            ));
        }
        connection = connection.child(readout(
            "Connected in",
            format!("{:.2} s", stats.connected_in.as_secs_f64()),
            cx,
        ));
        let mut video = card(cx);
        if let Some(pic) = &self.view.picture {
            if native {
                connection =
                    connection.child(readout("Streams", pic.stripes.len().to_string(), cx));
            }
            video = video.child(readout(
                "Resolution",
                format!("{} × {}", pic.width, pic.height),
                cx,
            ));
        }
        let scale = match (self.resolution.enabled, self.view.scale) {
            (false, Some(s)) => format!("Fixed · {s}×"),
            _ => self.resolution.label(stats.link_bps).to_owned(),
        };
        video = video
            .when_some(stats.desktop, |card, (w, h)| {
                card.child(readout("Display", format!("{w} × {h} pt"), cx))
            })
            .child(readout("Sizing", scale, cx))
            .when_some(stats.fps, |c, fps| {
                c.child(readout("Presented", format!("{fps:.1} fps"), cx))
            })
            .child(readout(
                if native { "Decoder" } else { "Quality" },
                stats.format,
                cx,
            ));
        if let Some(decode) = stats.timeline.iter().find(|s| s.name == "Decode") {
            video = video.child(readout("Decode p95", format!("{:.2} ms", decode.p95), cx));
        }
        let mut details = column()
            .gap(px(10.))
            .p(px(6.))
            .child(connection)
            .child(video);
        if native {
            details = details.child(
                card(cx)
                    .child(readout("Tiles received", stats.received.to_string(), cx))
                    .child(readout("Refresh requests", stats.requests.to_string(), cx)),
            );
        }
        if let Some(updates) = stats.updates {
            details = details.child(
                card(cx)
                    .child(readout("Updates", format!("{updates:.1} /s"), cx))
                    .when_some(stats.bytes_per_update, |c, b| {
                        c.child(readout("Per update", byte_count(b), cx))
                    }),
            );
        }
        if let Some(sample) = stats.timeline.first() {
            let mut timeline = card(cx);
            for stage in stats.timeline.iter() {
                timeline = timeline.child(readout(
                    stage.name,
                    format!("{:.1} / {:.1} ms", stage.median, stage.p95),
                    cx,
                ));
            }
            details = details
                .child(muted("Frame timeline · p50 / p95", cx).font_weight(FontWeight::SEMIBOLD))
                .child(timeline)
                .child(
                    muted(
                        format!(
                            "The last {} frames. Network is half the round trip.",
                            sample.count
                        ),
                        cx,
                    )
                    .text_size(px(11.)),
                );
        }
        details
            .child(item(cx, "Reconnect", |p, _, cx| p.connect(false, cx)))
            .child(item(cx, "Close Screen Sharing", |p, _, cx| {
                p.disconnect(cx);
                cx.emit(ScreenEvent::Close);
            }))
    }
}

fn byte_count(bytes: f64) -> String {
    if bytes >= 1_048_576. {
        format!("{:.1} MB", bytes / 1_048_576.)
    } else if bytes >= 1024. {
        format!("{:.1} KB", bytes / 1024.)
    } else {
        format!("{bytes:.0} bytes")
    }
}

fn card(cx: &App) -> Div {
    column()
        .flex_shrink_0()
        .gap_1()
        .p_2()
        .rounded_lg()
        .bg(cx.theme().muted)
}

fn readout(name: &'static str, value: impl Into<SharedString>, cx: &App) -> Div {
    row()
        .justify_between()
        .gap_2()
        .child(div().flex_shrink_0().child(name))
        .child(muted(value, cx).min_w_0().text_right())
}
