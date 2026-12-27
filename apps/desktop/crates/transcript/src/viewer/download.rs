use super::{Viewer, panel::control};
use crate::{TranscriptPane, attachment::Preview, media::Download};
use desktop_ui::{Spinner, column, icon, muted, row};
use gpui::{Anchor, AnyElement, App, Context, Div, FontWeight, Window, div, prelude::*, px};
use gpui_component::{ActiveTheme, Sizable, popover::Popover};
use gpui_kit_assets::IconName as I;

impl Viewer {
    fn inline_status(&self) -> bool {
        self.html_file()
            || cfg!(any(target_os = "windows", target_os = "linux"))
                && matches!(self.group.current().preview, Preview::Media(kind) if !kind.is_picture())
    }
}

impl TranscriptPane {
    pub(super) fn download_control(&self, viewer: &Viewer, cx: &Context<Self>) -> AnyElement {
        let file = viewer.group.current();
        let name = file.download_name().to_owned();
        let status = self.media.downloads.status(&file.source).cloned();
        let button = match status {
            Some(Download::Running) => {
                control("downloading", "Downloading…", I::Download, cx).loading(true)
            }
            Some(Download::Saved(_)) => control("reveal-download", reveal_title(), I::Check, cx),
            _ => control("download", "Download", I::Download, cx),
        }
        .on_click(cx.listener(|pane, _, window, cx| pane.activate_download(window, cx)));
        if viewer.inline_status() {
            return button.into_any_element();
        }
        Popover::new("lightbox-download")
            .anchor(Anchor::TopRight)
            .arrow(true)
            .trigger(button)
            .open(viewer.show_download && status.is_some())
            .content(move |_, _, cx| {
                notice(&name, status.as_ref().unwrap_or(&Download::Running), cx)
            })
            .on_open_change(cx.listener(|pane, open: &bool, _, cx| {
                if !*open && let Some(viewer) = pane.media.viewer.as_mut() {
                    viewer.show_download = false;
                    cx.notify();
                }
            }))
            .into_any_element()
    }

    fn activate_download(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(viewer) = self.media.viewer.as_mut() else {
            return;
        };
        let file = viewer.group.current();
        match self.media.downloads.status(&file.source) {
            Some(Download::Saved(path)) => {
                viewer.show_download = false;
                cx.reveal_path(path);
                cx.notify();
            }
            Some(Download::Running) => {}
            _ => {
                viewer.show_download = true;
                let file = file.clone();
                self.download_file(&file, window, cx);
            }
        }
    }

    pub(super) fn native_download_notice(&self, viewer: &Viewer, cx: &App) -> Option<Div> {
        if !viewer.inline_status() || !viewer.show_download {
            return None;
        }
        let file = viewer.group.current();
        let status = self.media.downloads.status(&file.source)?;
        Some(
            notice(file.download_name(), status, cx)
                .px(px(14.))
                .py(px(8.)),
        )
    }
}

fn reveal_title() -> &'static str {
    if cfg!(target_os = "macos") {
        "Show in Finder"
    } else {
        "Show in Folder"
    }
}

fn notice(name: &str, status: &Download, cx: &App) -> Div {
    let (symbol, title, detail) = match status {
        Download::Running => (
            Spinner::new().small().into_any_element(),
            format!("Downloading {name}…"),
            None,
        ),
        Download::Saved(_) => (
            icon(I::CircleCheck, 16.)
                .text_color(cx.theme().success)
                .into_any_element(),
            format!("Downloaded {name}"),
            Some("Saved to Downloads"),
        ),
        Download::Failed(error) => (
            icon(I::TriangleAlert, 16.)
                .text_color(cx.theme().warning)
                .into_any_element(),
            format!("Couldn’t download {name}"),
            Some(error.as_str()),
        ),
    };
    let mut notice = row().gap(px(10.)).max_w(px(420.)).child(symbol).child(
        column()
            .min_w_0()
            .gap(px(1.))
            .child(
                div()
                    .truncate()
                    .text_ellipsis_middle()
                    .font_weight(FontWeight::MEDIUM)
                    .child(title),
            )
            .children(
                detail.map(|text| muted(text.to_owned(), cx).text_size(px(11.)).line_clamp(2)),
            ),
    );
    if let Download::Saved(path) = status {
        let path = path.clone();
        notice = notice.child(
            div()
                .id("show-download")
                .flex_none()
                .text_color(cx.theme().link)
                .cursor_pointer()
                .child(reveal_title())
                .on_click(move |_, _, cx| cx.reveal_path(&path)),
        );
    }
    notice
}
