mod canvas;
mod drawing;
mod export;

use super::{
    Phase, Viewer,
    panel::{control, title_bar},
};
use crate::{TranscriptPane, media::AddMarkup};
use desktop_ui::{column, muted, row};
use drawing::{COLORS, Drawing, Tool};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Selectable,
    button::{Button, ButtonVariants},
    input::{Redo, Undo},
};
use gpui_kit_assets::IconName as I;
use std::{rc::Rc, sync::Arc};

pub(super) struct Markup {
    name: String,
    image: Arc<RenderImage>,
    add: Rc<AddMarkup>,
    drawing: Drawing,
    viewport: ScrollHandle,
    focus: FocusHandle,
    exporting: Option<Task<()>>,
    error: Option<String>,
}

enum Outcome {
    Cancel,
    Added,
}

impl EventEmitter<Outcome> for Markup {}

impl TranscriptPane {
    pub(super) fn markup_control(&self, viewer: &Viewer, cx: &Context<Self>) -> Option<Button> {
        if self.bot_archived() {
            return None;
        }
        let add = self.media.add_markup.clone()?;
        let Phase::Media(media) = &viewer.phase else {
            return None;
        };
        let image = media.read(cx).image()?;
        let name = viewer.group.current().name.clone();
        Some(
            control("mark-up", "Mark Up", I::Paintbrush).on_click(cx.listener(
                move |pane, _, window, cx| {
                    let Some(viewer) = pane.media.viewer.as_mut() else {
                        return;
                    };
                    let editor = cx.new(|cx| Markup {
                        name: name.clone(),
                        image: image.clone(),
                        add: add.clone(),
                        drawing: Drawing::default(),
                        viewport: ScrollHandle::new(),
                        focus: cx.focus_handle(),
                        exporting: None,
                        error: None,
                    });
                    cx.subscribe_in(&editor, window, |pane, _, result: &Outcome, window, cx| {
                        match result {
                            Outcome::Cancel => pane.cancel_markup(window, cx),
                            Outcome::Added => {
                                if !pane.focus.contains_focused(window, cx)
                                    && let Some(viewer) = &mut pane.media.viewer
                                {
                                    viewer.previous = window.focused(cx);
                                }
                                pane.dismiss_viewer(window, cx);
                            }
                        }
                    })
                    .detach();
                    window.focus(&editor.read(cx).focus.clone(), cx);
                    viewer.markup = Some(editor);
                    cx.notify();
                },
            )),
        )
    }

    fn cancel_markup(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(viewer) = &mut self.media.viewer {
            viewer.markup = None;
            if let Phase::Media(media) = &viewer.phase {
                media.update(cx, |media, cx| media.focus(window, cx));
            }
            cx.notify();
        }
    }

    pub(crate) fn marking_up(&self) -> bool {
        self.media
            .viewer
            .as_ref()
            .is_some_and(|viewer| viewer.markup.is_some())
    }

    pub(crate) fn close_preview(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.marking_up() && !window.modifiers().secondary(cx) {
            self.cancel_markup(window, cx);
        } else {
            self.dismiss_viewer(window, cx);
        }
    }
}

impl Markup {
    fn edit_history(&mut self, redo: bool, cx: &mut Context<Self>) {
        if self.exporting.is_none() {
            if redo {
                self.drawing.redo();
            } else {
                self.drawing.undo();
            }
            cx.notify();
        }
        cx.stop_propagation();
    }

    fn export(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.exporting.is_some() || self.drawing.marks.is_empty() {
            return;
        }
        self.error = None;
        let image = self.image.clone();
        let marks = self.drawing.marks.clone();
        let work =
            async move { tokio::task::spawn_blocking(move || export::png(&image, &marks)).await? };
        self.exporting = Some(desktop_ui::run_in(
            window,
            cx,
            work,
            |this, result, window, cx| {
                this.exporting = None;
                let name = export::name(&this.name);
                match result.and_then(|image| (this.add)(name, Arc::new(image), window, cx)) {
                    Ok(()) => cx.emit(Outcome::Added),
                    Err(error) => this.error = Some(error.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn header(&self, cx: &Context<Self>) -> Div {
        title_bar(&self.name, cx)
            .pr(px(14.))
            .child(
                Button::new("cancel-markup")
                    .mr(px(8.))
                    .label("Cancel")
                    .on_click(cx.listener(|_, _, _, cx| cx.emit(Outcome::Cancel))),
            )
            .child(
                Button::new("add-markup")
                    .primary()
                    .label("Add to Chat")
                    .disabled(self.drawing.marks.is_empty())
                    .loading(self.exporting.is_some())
                    .on_click(cx.listener(|editor, _, window, cx| editor.export(window, cx))),
            )
    }

    fn toolbar(&self, cx: &Context<Self>) -> Div {
        let mut bar = row()
            .w_full()
            .flex_none()
            .flex_wrap()
            .justify_center()
            .py(px(8.))
            .gap(px(4.))
            .border_t_1()
            .border_color(cx.theme().border);
        for (tool, name, glyph) in [
            (Tool::Pen, "Draw", I::Pencil),
            (Tool::Arrow, "Arrow", I::ArrowUpRight),
            (Tool::Rectangle, "Rectangle", I::RectangleHorizontal),
            (Tool::Oval, "Oval", I::Ellipse),
        ] {
            bar = bar.child(
                control(name, name, glyph)
                    .selected(self.drawing.tool == tool)
                    .on_click(cx.listener(move |editor, _, _, cx| {
                        editor.drawing.tool = tool;
                        cx.notify();
                    })),
            );
        }
        for (index, (name, color)) in COLORS.into_iter().enumerate() {
            bar = bar.child(
                row()
                    .id(("ink", index))
                    .role(Role::Button)
                    .aria_selected(self.drawing.ink == index)
                    .aria_label(name)
                    .cursor_pointer()
                    .justify_center()
                    .size(px(24.))
                    .rounded_full()
                    .when(self.drawing.ink == index, |ink| {
                        ink.border_2().border_color(cx.theme().foreground)
                    })
                    .child(
                        div()
                            .size(px(16.))
                            .rounded_full()
                            .bg(rgb(color))
                            .border_1()
                            .border_color(cx.theme().border),
                    )
                    .on_click(cx.listener(move |editor, _, _, cx| {
                        editor.drawing.ink = index;
                        cx.notify();
                    })),
            );
        }
        bar.child(
            control("undo", "Undo", I::Undo)
                .disabled(self.drawing.marks.is_empty())
                .on_click(cx.listener(|editor, _, _, cx| editor.edit_history(false, cx))),
        )
        .child(
            control("redo", "Redo", I::Redo)
                .disabled(!self.drawing.can_redo())
                .on_click(cx.listener(|editor, _, _, cx| editor.edit_history(true, cx))),
        )
    }
}

impl Render for Markup {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        column()
            .id("markup")
            .size_full()
            .track_focus(&self.focus)
            .on_action(cx.listener(|editor, _: &Undo, _, cx| editor.edit_history(false, cx)))
            .on_action(cx.listener(|editor, _: &Redo, _, cx| editor.edit_history(true, cx)))
            .on_key_down(cx.listener(|editor, event: &KeyDownEvent, _, cx| {
                let key = &event.keystroke;
                if key.modifiers.secondary(cx) && matches!(key.key.as_str(), "z" | "y") {
                    editor.edit_history(key.modifiers.shift || key.key == "y", cx);
                } else if !key.modifiers.modified() && key.key != "escape" {
                    cx.stop_propagation();
                }
            }))
            .child(self.header(cx))
            .child(
                div()
                    .flex_1()
                    .min_h_0()
                    .w_full()
                    .p(px(12.))
                    .child(self.canvas(cx)),
            )
            .children(
                self.error
                    .as_ref()
                    .map(|error| muted(error.clone(), cx).p(px(8.))),
            )
            .child(self.toolbar(cx))
    }
}
