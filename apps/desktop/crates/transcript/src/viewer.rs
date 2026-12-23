use crate::{
    TranscriptPane,
    attachment_group::Group,
    media::{File, Visual},
    output::Output,
    pictures::{Picture, Source},
};
use desktop_ui::{column, row};
use gpui::{
    AnyElement, App, ClipboardItem, Context, FocusHandle, Task, Window, div, img, prelude::*, px,
};
use gpui_component::{ActiveTheme, spinner::Spinner};
use std::sync::Arc;

pub(crate) struct Viewer {
    group: Group,
    phase: Phase,
    actual_size: bool,
    previous: Option<FocusHandle>,
}

enum Phase {
    Loading { _task: Task<()> },
    Ready(Picture),
    Text(Output),
    Failed(String),
}

impl Viewer {
    pub fn is_document(&self) -> bool {
        matches!(self.phase, Phase::Text(_))
    }

    pub fn original(&self, source: &Source) -> Option<Arc<gpui::Image>> {
        let file = self.group.current();
        if file.visual == Some(Visual::Image)
            && file.source == *source
            && let Phase::Ready(image) = &self.phase
        {
            return Some(image.original.clone());
        }
        None
    }

    pub fn release(self, cx: &mut App) {
        self.phase.release(cx);
    }

    fn load(
        group: &Group,
        client: desktop_core::Client,
        cx: &mut Context<TranscriptPane>,
    ) -> Phase {
        let file = group.current().clone();
        let svg = cx.svg_renderer();
        let work = async move {
            if let Some(visual) = file.visual {
                let poster = visual != Visual::Image;
                let image = file.source.load(client, poster, svg).await?;
                Ok(Phase::Ready(image))
            } else {
                let document = tokio::time::timeout(
                    std::time::Duration::from_secs(30),
                    file.document(&client),
                )
                .await??;
                Ok(Phase::Text(document))
            }
        };
        let task = desktop_ui::run(cx, work, |pane, result, _| {
            if let Some(viewer) = pane.media.viewer.as_mut() {
                viewer.phase = result.unwrap_or_else(|error| Phase::Failed(error.to_string()));
            }
        });
        Phase::Loading { _task: task }
    }
}

impl Phase {
    fn release(self, cx: &mut App) {
        if let Phase::Ready(image) = self {
            cx.drop_image(image.render, None);
        }
    }

    fn body(
        &self,
        pane: &TranscriptPane,
        viewer: &Viewer,
        cx: &mut Context<TranscriptPane>,
    ) -> AnyElement {
        match self {
            Phase::Loading { .. } => {
                let poster = pane
                    .media
                    .thumbnails
                    .read(cx)
                    .poster(&viewer.group.current().source);
                div()
                    .relative()
                    .size_full()
                    .flex()
                    .items_center()
                    .justify_center()
                    .children(poster.map(|image| img(image).size_full()))
                    .child(div().absolute().child(Spinner::new()))
                    .into_any_element()
            }
            Phase::Text(output) if output.text.is_empty() => {
                div().child("Empty file").into_any_element()
            }
            Phase::Text(output) => {
                let id = format!("viewer:{}", viewer.group.index());
                div()
                    .id("document-viewport")
                    .size_full()
                    .overflow_scroll()
                    .child(pane.output(id, output, false, cx))
                    .into_any_element()
            }
            Phase::Failed(error) => {
                let file = viewer.group.current().clone();
                column()
                    .items_center()
                    .gap(px(8.))
                    .child(format!("Preview unavailable · {error}"))
                    .child(
                        action("Retry", cx).on_click(cx.listener(move |pane, _, window, cx| {
                            pane.show_viewer(file.clone(), window, cx)
                        })),
                    )
                    .into_any_element()
            }
            Phase::Ready(image) => {
                let size = image.render.size(0);
                div()
                    .id(("image-viewport", viewer.group.index()))
                    .size_full()
                    .overflow_scroll()
                    .child(
                        img(image.render.clone())
                            .id(("original", viewer.group.index()))
                            .flex_none()
                            .cursor_pointer()
                            .when(!viewer.actual_size, |d| d.size_full())
                            .when(viewer.actual_size, |d| {
                                d.w(px(size.width.0 as f32)).h(px(size.height.0 as f32))
                            })
                            .on_click(cx.listener(|pane, _, _, cx| pane.toggle_size(cx))),
                    )
                    .into_any_element()
            }
        }
    }
}

impl TranscriptPane {
    pub(crate) fn show_viewer(&mut self, file: File, window: &mut Window, cx: &mut Context<Self>) {
        let previous = if let Some(viewer) = self.media.viewer.take() {
            let previous = viewer.previous.clone();
            viewer.release(cx);
            previous
        } else {
            window.focused(cx)
        };
        window.focus(&self.focus, cx);
        self.reset_selection(cx);
        gpui_base::TextSelection::clear(window, cx);
        let group = Group::new(file, &self.history);
        let phase = Viewer::load(&group, self.client.clone(), cx);
        self.media.viewer = Some(Viewer {
            group,
            phase,
            actual_size: false,
            previous,
        });
        cx.notify();
    }

    pub(crate) fn step_viewer(
        &mut self,
        delta: isize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(viewer) = self.media.viewer.as_mut()
            && viewer.group.step(delta)
        {
            gpui_base::TextSelection::clear(window, cx);
            window.focus(&self.focus, cx);
            let phase = Viewer::load(&viewer.group, self.client.clone(), cx);
            std::mem::replace(&mut viewer.phase, phase).release(cx);
            viewer.actual_size = false;
            cx.notify();
        }
    }

    pub(crate) fn dismiss_viewer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(viewer) = self.media.viewer.take() {
            gpui_base::TextSelection::clear(window, cx);
            self.output_pages
                .retain(|key, _| !key.starts_with("viewer:"));
            if let Some(previous) = &viewer.previous {
                window.focus(previous, cx);
            }
            viewer.release(cx);
            cx.notify();
        }
    }

    pub(crate) fn copy_preview(&self, cx: &mut Context<Self>) {
        if let Some(viewer) = &self.media.viewer
            && let Some(image) = viewer.original(&viewer.group.current().source)
        {
            cx.write_to_clipboard(ClipboardItem::new_image(&image));
        }
    }

    pub(crate) fn toggle_size(&mut self, cx: &mut Context<Self>) {
        if let Some(viewer) = self.media.viewer.as_mut() {
            viewer.actual_size = !viewer.actual_size;
            cx.notify();
        }
    }

    pub(crate) fn preview(&self, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let viewer = self.media.viewer.as_ref()?;
        let file = viewer.group.current().clone();
        let mut controls = row()
            .w_full()
            .flex_wrap()
            .gap(px(12.))
            .child(div().flex_1().min_w_0().truncate().child(file.name.clone()));
        if let Some(position) = viewer.group.position() {
            controls =
                controls
                    .child(action("‹", cx).on_click(
                        cx.listener(|pane, _, window, cx| pane.step_viewer(-1, window, cx)),
                    ))
                    .child(position)
                    .child(action("›", cx).on_click(
                        cx.listener(|pane, _, window, cx| pane.step_viewer(1, window, cx)),
                    ));
        }
        if file.bytes > 0 {
            controls = controls.child(
                desktop_ui::muted(format!("{} KB", file.bytes.div_ceil(1024)), cx)
                    .text_size(px(11.)),
            );
        }
        if matches!(viewer.phase, Phase::Ready(_)) {
            let label = if viewer.actual_size { "Fit" } else { "100%" };
            controls = controls.child(
                action(label, cx).on_click(cx.listener(|pane, _, _, cx| pane.toggle_size(cx))),
            );
            if file.visual == Some(Visual::Image) {
                controls = controls.child(
                    action("Copy Image", cx)
                        .on_click(cx.listener(|pane, _, _, cx| pane.copy_preview(cx))),
                );
            }
        }
        controls = controls
            .child(
                action("Save As…", cx)
                    .on_click(cx.listener(move |pane, _, _, cx| pane.save_file(file.clone(), cx))),
            )
            .child(
                action("Close", cx)
                    .on_click(cx.listener(|pane, _, window, cx| pane.dismiss_viewer(window, cx))),
            );
        Some(
            column()
                .id("attachment-preview")
                .absolute()
                .inset_0()
                .bg(cx.theme().background.opacity(0.97))
                .items_center()
                .p(px(16.))
                .gap(px(10.))
                .occlude()
                .child(
                    row()
                        .flex_1()
                        .min_h_0()
                        .w_full()
                        .justify_center()
                        .child(viewer.phase.body(self, viewer, cx)),
                )
                .child(controls),
        )
    }
}

fn action(label: &'static str, cx: &App) -> gpui::Stateful<gpui::Div> {
    div()
        .id(label)
        .cursor_pointer()
        .text_color(cx.theme().link)
        .child(label)
}
