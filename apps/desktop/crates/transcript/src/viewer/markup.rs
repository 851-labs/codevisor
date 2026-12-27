mod background;
mod canvas;
mod drawing;
mod export;
mod model;
mod pages;
mod scrubber;
mod toolbar;

use super::{
    Phase, Viewer,
    panel::{control, title_bar},
};
use crate::{TranscriptPane, media::AddMarkup};
use background::{Background, Source};
use desktop_media::preview::Kind;
use desktop_ui::{column, muted};
use drawing::Drawing;
use gpui::{prelude::*, *};
use gpui_component::{
    Disableable,
    button::{Button, ButtonVariants},
    input::{Redo, Undo},
    menu::PopupMenu,
};
use gpui_kit_assets::IconName as I;
use model::{Model, Resume};
use std::{rc::Rc, sync::Arc};

pub(super) struct Markup {
    name: String,
    background: Background,
    owner: WeakEntity<TranscriptPane>,
    media: EntityId,
    model: Option<Model>,
    drawing: Drawing,
    viewport: ScrollHandle,
    focus: FocusHandle,
    color_menu: Option<Entity<PopupMenu>>,
    exporting: Option<Task<()>>,
    scrubber: Option<scrubber::Scrubber>,
    error: Option<String>,
}

enum Outcome {
    Cancel,
    Added,
}

impl EventEmitter<Outcome> for Markup {}

impl Viewer {
    fn editing(&self, media: EntityId, editor: EntityId) -> bool {
        matches!(&self.phase, Phase::Media(current) if current.entity_id() == media)
            && self
                .markup
                .as_ref()
                .is_some_and(|active| active.entity_id() == editor)
    }
}

impl TranscriptPane {
    fn allows_markup(&self) -> bool {
        self.media.add_markup.is_some() && !self.bot_read_only() && !self.has_open_bot_thread()
    }

    pub(super) fn markup_control(&self, viewer: &Viewer, cx: &Context<Self>) -> Option<AnyElement> {
        if !self.allows_markup() || viewer.markup.is_some() {
            return None;
        }
        let Phase::Media(media) = &viewer.phase else {
            return None;
        };
        let kind = media.read(cx).markup_kind()?;
        let id = media.entity_id();
        let button = control("mark-up", "Mark Up", I::Paintbrush, cx);
        if kind == Kind::Pdf {
            return Some(pages::picker(button, media, cx));
        }
        Some(
            button
                .on_click(cx.listener(move |pane, _, window, cx| {
                    pane.start_markup(id, kind, None, window, cx);
                }))
                .into_any_element(),
        )
    }

    fn start_markup(
        &mut self,
        id: EntityId,
        kind: Kind,
        page: Option<u32>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.allows_markup() {
            return;
        }
        let Some(viewer) = self.media.viewer.as_mut().filter(|v| v.markup.is_none()) else {
            return;
        };
        let Phase::Media(media) = &viewer.phase else {
            return;
        };
        if media.entity_id() != id || media.read(cx).markup_kind() != Some(kind) {
            return;
        }
        let Some(source) = Source::select(media.read(cx), page) else {
            return;
        };
        let owner = cx.weak_entity();
        let name = viewer.group.current().name.clone();
        let editor = cx.new(|cx| Markup {
            name,
            owner,
            media: id,
            model: (kind == Kind::Model).then(|| Model::new(media.clone(), cx)),
            background: source.load(window, cx),
            drawing: Drawing::default(),
            viewport: ScrollHandle::new(),
            focus: cx.focus_handle(),
            color_menu: None,
            exporting: None,
            scrubber: None,
            error: None,
        });
        cx.subscribe_in(
            &editor,
            window,
            move |pane, editor, result: &Outcome, window, cx| {
                if !pane
                    .media
                    .viewer
                    .as_ref()
                    .is_some_and(|v| v.editing(id, editor.entity_id()))
                {
                    return;
                }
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
            },
        )
        .detach();
        window.focus(&editor.read(cx).focus.clone(), cx);
        viewer.markup = Some(editor);
        cx.notify();
    }

    fn cancel_markup(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(viewer) = &mut self.media.viewer {
            if let Phase::Media(media) = &viewer.phase
                && let Some(editor) = &viewer.markup
                && let Some(frame) = editor.read(cx).video()
            {
                media.read(cx).show_frame(frame);
            }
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
    fn active_add(&self, cx: &Context<Self>) -> Option<Rc<AddMarkup>> {
        let owner = self.owner.upgrade()?;
        let pane = owner.read(cx);
        let viewer = pane.media.viewer.as_ref()?;
        if !viewer.editing(self.media, cx.entity_id()) || !pane.allows_markup() {
            return None;
        }
        pane.media.add_markup.clone()
    }

    fn edit_history(&mut self, redo: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.moving() {
            self.finish_move(Resume::History(redo), window, cx);
        } else if self.exporting.is_none() && !self.model_busy() {
            if redo {
                self.drawing.redo();
            } else {
                self.drawing.undo();
            }
            cx.notify();
        }
        cx.stop_propagation();
    }

    fn can_export(&self) -> bool {
        if self
            .scrubber
            .as_ref()
            .is_some_and(scrubber::Scrubber::seeking)
        {
            return false;
        }
        !self.drawing.marks.is_empty()
            && !self.model_busy()
            && self.exporting.is_none()
            && self.background.image().is_some()
    }

    fn export(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_export() {
            return;
        }
        if self.moving() {
            self.finish_move(Resume::Export, window, cx);
            return;
        }
        let Some(image) = self.background.image().cloned() else {
            return;
        };
        self.error = None;
        let marks = self.drawing.marks.clone();
        let work =
            async move { tokio::task::spawn_blocking(move || export::png(&image, &marks)).await? };
        self.exporting = Some(desktop_ui::run_in(
            window,
            cx,
            work,
            |this, result, window, cx| {
                this.exporting = None;
                let Some(add) = this.active_add(cx) else {
                    this.error = Some("This chat is no longer available for markup.".into());
                    return;
                };
                let name = export::name(&this.name, this.background.context());
                match result.and_then(|image| add(name, Arc::new(image), window, cx)) {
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
                    .disabled(!self.can_export())
                    .loading(self.exporting.is_some())
                    .on_click(cx.listener(|editor, _, window, cx| editor.export(window, cx))),
            )
    }
}

impl Render for Markup {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        column()
            .id("markup")
            .size_full()
            .track_focus(&self.focus)
            .on_action(
                cx.listener(|editor, _: &Undo, window, cx| editor.edit_history(false, window, cx)),
            )
            .on_action(
                cx.listener(|editor, _: &Redo, window, cx| editor.edit_history(true, window, cx)),
            )
            .on_key_down(cx.listener(|editor, event: &KeyDownEvent, window, cx| {
                let key = &event.keystroke;
                if key.modifiers.secondary(cx) && matches!(key.key.as_str(), "z" | "y") {
                    editor.edit_history(key.modifiers.shift || key.key == "y", window, cx);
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
                    .child(self.surface(cx)),
            )
            .children(
                self.error
                    .as_ref()
                    .map(|error| muted(error.clone(), cx).p(px(8.))),
            )
            .when(self.background.image().is_some(), |editor| {
                editor.child(self.footer(cx))
            })
    }
}

#[cfg(all(test, feature = "ui-frames"))]
mod tests {
    use super::{Background, Drawing, Markup, column, drawing};
    use gpui::{
        AppContext as _, Bounds, Context, Entity, IntoElement, KeyUpEvent, Keystroke, Modifiers,
        Pixels, Point, Render, ScrollHandle, TestAppContext, VisualTestContext, WeakEntity, Window,
        div, point, prelude::*, px,
    };
    use tiny_skia::Pixmap;

    struct Card {
        width: Pixels,
        editor: Entity<Markup>,
    }

    impl Render for Card {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            div().size_full().child(
                column()
                    .w(self.width)
                    .h(px(320.))
                    .child(self.editor.clone()),
            )
        }
    }

    fn editor(cx: &mut Context<Markup>) -> Markup {
        let png = Pixmap::new(16, 10).unwrap().encode_png().unwrap();
        Markup {
            name: "photo.png".into(),
            background: Background::Image(desktop_media::preview::raster(&png).unwrap()),
            owner: WeakEntity::new_invalid(),
            media: cx.entity_id(),
            model: None,
            drawing: Drawing::default(),
            viewport: ScrollHandle::new(),
            focus: cx.focus_handle(),
            color_menu: None,
            exporting: None,
            scrubber: None,
            error: None,
        }
    }

    fn mount(app: &mut TestAppContext, width: Pixels) -> (Entity<Card>, &mut VisualTestContext) {
        app.update(gpui_component::init);
        app.add_window_view(|_, cx| Card {
            width,
            editor: cx.new(editor),
        })
    }

    fn canvas(card: &Entity<Card>, cx: &mut VisualTestContext) -> Bounds<Pixels> {
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            card.read(cx).editor.read(cx).viewport.bounds()
        })
    }

    fn click(cx: &mut VisualTestContext, position: Point<Pixels>) {
        cx.update(|window, cx| window.draw(cx).clear(cx));
        cx.simulate_click(position, Modifiers::none());
    }

    #[test]
    fn the_toolbar_preserves_drawing_space_as_the_card_narrows() {
        let mut app = TestAppContext::single();
        let (card, cx) = mount(&mut app, px(480.));
        let wide = canvas(&card, cx);
        assert_eq!(wide.left(), px(12.));
        assert_eq!(wide.right(), px(468.));
        assert_eq!(wide.bottom(), px(259.));

        let top_of_blue = point(px(288.), px(280.5));
        click(cx, top_of_blue);
        let editor = card.read_with(cx, |card, _| card.editor.clone());
        assert_eq!(
            editor.read_with(cx, |e, _| drawing::COLORS[e.drawing.ink].0),
            "Blue"
        );

        card.update(cx, |card, cx| {
            card.width = px(292.);
            cx.notify();
        });
        let narrow = canvas(&card, cx);
        assert_eq!(narrow.size.height, wide.size.height);
        assert_eq!(narrow.right(), px(280.));
        let picker = point(px(178.), px(296.));
        click(cx, picker);
        cx.simulate_keystrokes("up enter");
        click(cx, narrow.center());
        editor.read_with(cx, |e, _| {
            assert_eq!(e.drawing.marks.len(), 1);
            assert_eq!(e.drawing.marks[0].color, 0x000000);
        });

        let undo = point(px(221.), px(296.));
        let redo = point(px(253.), px(296.));
        click(cx, undo);
        assert!(editor.read_with(cx, |e, _| e.drawing.marks.is_empty()));
        click(cx, redo);
        assert_eq!(editor.read_with(cx, |e, _| e.drawing.marks.len()), 1);
    }

    #[test]
    fn the_color_menu_closes_on_a_second_click_or_escape_and_returns_keyboard_focus() {
        let mut app = TestAppContext::single();
        let (card, cx) = mount(&mut app, px(352.));
        let editor = card.read_with(cx, |card, _| card.editor.clone());
        let picker = point(px(208.), px(296.));
        click(cx, picker);
        assert!(editor.read_with(cx, |e, _| e.color_menu.is_some()));
        click(cx, picker);
        assert!(editor.read_with(cx, |e, _| e.color_menu.is_none()));
        click(cx, picker);
        assert!(editor.read_with(cx, |e, _| e.color_menu.is_some()));
        cx.simulate_keystrokes("escape");
        assert!(editor.read_with(cx, |e, _| e.color_menu.is_none()));
        cx.simulate_keystrokes("left");
        cx.simulate_keystrokes("space");
        cx.simulate_event(KeyUpEvent {
            keystroke: Keystroke::parse("space").unwrap(),
        });
        assert!(editor.read_with(cx, |e, _| e.drawing.tool == drawing::Tool::Oval));
    }
}
