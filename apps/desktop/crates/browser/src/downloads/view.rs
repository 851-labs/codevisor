use super::{Item, State, percentage};
use crate::{BrowserPane, Controls, commands::Command, downloads::Progress};
use desktop_ui::{column, icon, row};
use gpui::{Context, IntoElement, Role, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::Button,
    progress::{Progress as Bar, ProgressCircle},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

impl BrowserPane {
    pub(crate) fn downloads_button(
        &self,
        c: &Controls,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let progress = c.downloads.read(cx).active_progress();
        Self::button("Downloads", Command::Downloads(!c.show_downloads), true, cx)
            .w(px(34.))
            .h(px(32.))
            .child(
                div()
                    .relative()
                    .flex()
                    .items_center()
                    .justify_center()
                    .size(px(18.))
                    .rounded_full()
                    .border_1()
                    .border_color(cx.theme().foreground)
                    .child(icon(IconName::ArrowDown, 13.))
                    .when_some(progress, |d, value| {
                        d.child(
                            div().absolute().child(
                                ProgressCircle::new("active-downloads")
                                    .with_size(px(21.))
                                    .value(value)
                                    .color(cx.theme().primary),
                            ),
                        )
                    }),
            )
    }

    pub(crate) fn downloads_list(
        &self,
        c: &Controls,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let downloads = c.downloads.read(cx);
        let finished = downloads.items.iter().any(Item::finished);
        let rows = downloads
            .items
            .iter()
            .map(|item| download_row(item, cx))
            .collect::<Vec<_>>();
        column()
            .id("browser-downloads")
            .occlude()
            .w(px(340.))
            .max_w_full()
            .rounded(px(14.))
            .overflow_hidden()
            .bg(cx.theme().background)
            .border_1()
            .border_color(cx.theme().border)
            .shadow_lg()
            .on_mouse_up_out(
                gpui::MouseButton::Left,
                cx.listener(|pane, _, _, cx| {
                    if let Some(c) = &mut pane.controls {
                        c.show_downloads = false;
                        cx.notify();
                    }
                }),
            )
            .child(
                column()
                    .id("browser-download-rows")
                    .max_h(px(320.))
                    .overflow_y_scroll()
                    .p(px(6.))
                    .gap(px(2.))
                    .children(rows),
            )
            .child(
                row()
                    .border_t_1()
                    .border_color(cx.theme().border)
                    .p(px(10.))
                    .justify_end()
                    .child(
                        Button::new("clear-downloads")
                            .label("Clear")
                            .small()
                            .disabled(!finished)
                            .on_click(cx.listener(|pane, _, _, cx| {
                                if let Some(c) = &pane.controls {
                                    c.downloads.update(cx, |list, cx| {
                                        list.clear_finished();
                                        cx.notify();
                                    });
                                }
                            })),
                    ),
            )
    }
}

fn download_row(item: &Item, cx: &Context<BrowserPane>) -> impl IntoElement + use<> {
    let id = item.id;
    let text = column()
        .flex_1()
        .min_w_0()
        .gap(px(3.))
        .child(div().truncate().child(item.name.clone()))
        .when_some(item.progress(), |d, value| {
            d.child(Bar::new(("download-progress", id)).small().value(value))
        })
        .child(
            div()
                .text_size(px(11.))
                .text_color(cx.theme().muted_foreground)
                .child(item.status()),
        );
    row()
        .id(("browser-download", id))
        .flex_none()
        .w_full()
        .gap(px(10.))
        .px(px(8.))
        .py(px(6.))
        .child(icon(IconName::File, 32.))
        .child(text)
        .when(matches!(item.state, State::Receiving { .. }), |d| {
            d.child(
                Button::new(("cancel-download", id))
                    .icon(IconName::CircleX)
                    .small()
                    .tooltip("Cancel")
                    .on_click(cx.listener(move |pane, _, _, cx| {
                        if let Some(c) = &pane.controls {
                            c.downloads
                                .update(cx, |list, cx| list.update(id, Progress::Canceled, cx));
                        }
                    })),
            )
        })
        .when_some(item.completed_path(), |d, path| {
            let reveal = path.clone();
            let label = if cfg!(target_os = "macos") {
                "Show in Finder"
            } else {
                "Show in folder"
            };
            d.role(Role::Button)
                .aria_label("Open")
                .tooltip(|window, cx| Tooltip::new("Open").build(window, cx))
                .on_click(move |event, _, cx| {
                    if event.click_count() == 2 {
                        cx.open_with_system(&path);
                    }
                })
                .child(
                    Button::new(("reveal-download", id))
                        .icon(IconName::Search)
                        .small()
                        .tooltip(label)
                        .on_click(move |_, _, cx| {
                            cx.stop_propagation();
                            cx.reveal_path(&reveal);
                        }),
                )
        })
}

impl Item {
    fn completed_path(&self) -> Option<std::path::PathBuf> {
        match &self.state {
            State::Complete { path, .. } => Some(path.clone()),
            _ => None,
        }
    }

    fn progress(&self) -> Option<f32> {
        match self.state {
            State::Receiving {
                received, total, ..
            } if total > 0 => Some(percentage(received as f64, total as f64)),
            _ => None,
        }
    }

    fn status(&self) -> String {
        match self.state {
            State::Receiving {
                received, total: 0, ..
            } => bytes(received),
            State::Receiving {
                received, total, ..
            } => format!("{} of {}", bytes(received), bytes(total)),
            State::Publishing => "Saving…".into(),
            State::Complete { size, .. } => bytes(size),
            State::Failed => "Failed".into(),
            State::Canceled => "Canceled".into(),
        }
    }
}

fn bytes(count: u64) -> String {
    if count < 1000 {
        return match count {
            0 => "Zero bytes".into(),
            1 => "1 byte".into(),
            _ => format!("{count} bytes"),
        };
    }
    let mut size = count as f64;
    for unit in ["KB", "MB", "GB", "TB", "PB", "EB"] {
        size /= 1000.;
        if size < 1000. {
            let digits = match unit {
                "KB" => 0,
                "MB" => 1,
                _ => 2,
            };
            let rounded = format!("{size:.digits$}");
            let value = if digits == 0 {
                rounded.as_str()
            } else {
                rounded.trim_end_matches('0').trim_end_matches('.')
            };
            return format!("{value} {unit}");
        }
    }
    format!("{count} bytes")
}
