use super::Frame;
use anyhow::{Context as _, Result, ensure};
use gpui::{App, Entity, EntityId, FocusHandle, Focusable, Pixels, Size, Window};
use gpui_component::input::InputState;
use std::{
    cell::{Cell, OnceCell},
    ops::Range,
};

pub(crate) struct FrameFind {
    focus: FocusHandle,
    applied: OnceCell<EntityId>,
    pub chat_viewport: Cell<Option<Size<Pixels>>>,
    pub file_match: OnceCell<Option<Range<usize>>>,
}

impl FrameFind {
    pub(crate) fn opened(content: FocusHandle, window: &Window, cx: &App) -> Result<Self> {
        let focus = window
            .focused(cx)
            .filter(|focus| *focus != content)
            .context("Find did not take focus.")?;
        Ok(Self {
            focus,
            applied: OnceCell::new(),
            chat_viewport: Cell::new(None),
            file_match: OnceCell::new(),
        })
    }

    pub(crate) fn visible(&self, window: &Window) -> Result<bool> {
        ensure!(self.focus.is_focused(window), "Find lost focus.");
        Ok(self.focus.is_rendered(window))
    }

    pub(crate) fn prepare_input(
        &self,
        spec: &Frame,
    ) -> impl FnOnce(&Entity<InputState>, &mut Window, &mut App) -> Result<bool> {
        move |field, window, cx| {
            let query = spec.find.as_deref().context("Missing Find input.")?;
            self.prepare(field, query, window, cx)
        }
    }

    fn prepare(
        &self,
        field: &Entity<InputState>,
        query: &str,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<bool> {
        let input = field.read(cx);
        ensure!(
            field.focus_handle(cx) == self.focus && input.is_editable() && !input.is_composing(),
            "The Find field changed during capture."
        );
        let bounds = input.input_bounds();
        if !self.visible(window)?
            || bounds.is_empty()
            || !window.fully_visible_bounds().contains(&bounds.center())
        {
            return Ok(false);
        }
        if let Some(id) = self.applied.get() {
            ensure!(
                *id == field.entity_id()
                    && input.value().as_ref() == query
                    && input.selected_range() == (query.len()..query.len()),
                "The Find input changed during capture."
            );
            return Ok(true);
        }

        ensure!(
            input.selected_range() == (0..input.text().len()),
            "Find is not ready for input."
        );
        field.update(cx, |input, cx| input.replace(query.to_owned(), window, cx));
        ensure!(
            self.applied.set(field.entity_id()).is_ok(),
            "Find was already applied."
        );
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Context, IntoElement, Render, TestAppContext, div, prelude::*, px, size};
    use gpui_component::input::{Input, InputEvent};

    struct Fields {
        content: Entity<InputState>,
        search: Entity<InputState>,
        changes: usize,
    }

    impl Fields {
        fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
            let content = cx.new(|cx| InputState::new(window, cx));
            let search = cx.new(|cx| InputState::new(window, cx));
            cx.subscribe(&search, |fields, _, event: &InputEvent, _| {
                if matches!(event, InputEvent::Change) {
                    fields.changes += 1;
                }
            })
            .detach();
            content.focus_handle(cx).focus(window, cx);
            Self {
                content,
                search,
                changes: 0,
            }
        }
    }

    impl Render for Fields {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            div()
                .flex()
                .flex_col()
                .w(px(300.))
                .child(Input::new(&self.content))
                .child(Input::new(&self.search))
        }
    }

    #[test]
    fn find_edits_only_its_focused_field_once_and_never_repairs_changed_input() {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (view, cx) = app.add_window_view(Fields::new);
        let (content, search) = view.read_with(cx, |fields, _| {
            (fields.content.clone(), fields.search.clone())
        });
        let text = "  Été 🐚  ";
        let find = cx.update(|window, cx| {
            let focus = content.focus_handle(cx);
            assert!(FrameFind::opened(focus.clone(), window, cx).is_err());
            search.update(cx, |input, cx| input.focus(window, cx));
            let find = FrameFind::opened(focus, window, cx).unwrap();
            window.draw(cx).clear(cx);
            assert!(find.prepare(&content, text, window, cx).is_err());
            assert!(content.read(cx).value().is_empty());
            assert!(!find.prepare(&search, text, window, cx).unwrap());
            find
        });

        cx.simulate_resize(size(px(420.), px(320.)));
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            assert!(find.prepare(&search, text, window, cx).unwrap());
            assert_eq!(search.read(cx).value().as_ref(), text);
            assert_eq!(view.read(cx).changes, 1);
            content.focus_handle(cx).focus(window, cx);
            assert!(find.prepare(&search, text, window, cx).is_err());
            search.update(cx, |input, cx| {
                input.focus(window, cx);
                input.set_value("edited", window, cx);
            });
            assert!(find.prepare(&search, text, window, cx).is_err());
            assert_eq!(search.read(cx).value().as_ref(), "edited");
        });
        assert_eq!(view.read_with(cx, |fields, _| fields.changes), 1);
    }
}
