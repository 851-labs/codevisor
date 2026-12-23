mod view;

use crate::{
    InspectorEvent,
    document::{self, Buffer, Issue},
    git::language,
    paths, transfer,
};
use desktop_core::Client;
use desktop_ui::run;
use gpui::{prelude::*, *};
use gpui_component::input::{EditorState, InputEvent, InputState, Position, RopeExt};
use std::{sync::Arc, time::Duration};

pub(super) struct Source {
    client: Client,
    path: String,
    editor: Entity<EditorState>,
    focus: FocusHandle,
    line: Entity<InputState>,
    buffer: Buffer,
    preview: bool,
    picture: Option<Arc<Image>>,
    wrap: bool,
    numbers: bool,
    show_line: bool,
    loading: Option<Task<()>>,
    debounce: Option<Task<()>>,
    message: Option<String>,
    zoom: f32,
}

impl EventEmitter<InspectorEvent> for Source {}

impl Source {
    pub fn new(client: Client, path: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let editor = cx.new(|cx| {
            EditorState::new(window, cx)
                .language(language(&path))
                .line_number(true)
                .soft_wrap(false)
                .searchable(true)
                .replaceable(true)
        });
        let line = cx.new(|cx| InputState::new(window, cx).placeholder("Line:column"));
        cx.subscribe(&editor, |this, _, event: &InputEvent, cx| match event {
            InputEvent::Change => this.changed(cx),
            InputEvent::Blur if this.debounce.is_some() => this.save(false, cx),
            _ => {}
        })
        .detach();
        cx.observe(&editor, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&line, window, |this, _, event: &InputEvent, window, cx| {
            if matches!(event, InputEvent::PressEnter { .. }) {
                this.go(window, cx);
            }
        })
        .detach();
        let image = transfer::media(&path) && paths::extension(&path) != "svg";
        let mut source = Self {
            client,
            path,
            editor,
            focus: cx.focus_handle(),
            line,
            buffer: Buffer::default(),
            preview: image,
            picture: None,
            wrap: false,
            numbers: true,
            show_line: false,
            loading: None,
            debounce: None,
            message: None,
            zoom: 1.,
        };
        source.refresh(window, cx);
        if !image {
            cx.spawn_in(window, async move |weak, cx| {
                loop {
                    cx.background_executor().timer(Duration::from_secs(3)).await;
                    let alive = cx.update(|window, cx| {
                        weak.update(cx, |this, cx| {
                            if window.is_window_active()
                                && this.focus.is_rendered(window)
                                && this.buffer.base.is_some()
                                && this.buffer.issue.is_none()
                            {
                                this.refresh(window, cx);
                            }
                        })
                        .is_ok()
                    });
                    if !matches!(alive, Ok(true)) {
                        break;
                    }
                }
            })
            .detach();
        }
        // A pane can disappear during the debounce interval.
        cx.on_release(|this, cx| {
            if this.debounce.is_some()
                && let Some(save) = this.buffer.begin(this.editor.read(cx).text(), false)
            {
                desktop_core::spawn(save.send(this.client.clone(), this.path.clone()));
            }
        })
        .detach();
        source
    }

    fn refresh(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.loading.is_some() || self.buffer.saving {
            return;
        }
        let client = self.client.clone();
        let path = self.path.clone();
        if transfer::media(&path) && paths::extension(&path) != "svg" {
            self.message = None;
            self.loading = Some(run(
                cx,
                async move { transfer::preview(&client, &path).await },
                |this, result, _| {
                    this.loading = None;
                    match result {
                        Ok(image) => this.picture = Some(image),
                        Err(err) => this.message = Some(err.to_string()),
                    }
                },
            ));
            cx.notify();
            return;
        }
        let version = self.buffer.version();
        let requested = version.clone();
        self.loading = Some(desktop_ui::run_in(
            window,
            cx,
            async move { Ok(document::read(client, path, requested).await) },
            move |this, result, window, cx| {
                this.loading = None;
                let response = result.unwrap_or_else(|err| Err(Issue::from(err)));
                if this
                    .buffer
                    .receive(version, response, this.editor.read(cx).text())
                {
                    this.install(window, cx);
                }
            },
        ));
    }

    fn install(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self
            .buffer
            .base
            .as_ref()
            .and_then(|b| b.content.clone())
            .unwrap_or_default();
        self.editor
            .update(cx, |input, cx| input.set_value(text, window, cx));
        self.debounce = None;
    }

    fn changed(&mut self, cx: &mut Context<Self>) {
        self.buffer.changed(self.editor.read(cx).text());
        self.debounce = None;
        if self.buffer.dirty && !self.buffer.saving && self.buffer.issue.is_none() {
            self.debounce = Some(cx.spawn(async move |weak, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(500))
                    .await;
                let _ = weak.update(cx, |this, cx| this.save(false, cx));
            }));
        }
        cx.notify();
    }

    fn save(&mut self, recreate: bool, cx: &mut Context<Self>) {
        self.debounce = None;
        let Some(save) = self.buffer.begin(self.editor.read(cx).text(), recreate) else {
            return;
        };
        let client = self.client.clone();
        let path = self.path.clone();
        // Keep the document alive while saving, including any edits queued behind this one.
        let source = cx.entity();
        cx.spawn(async move |_, cx| {
            let result = desktop_core::spawn(save.send(client, path))
                .await
                .unwrap_or_else(|err| Err(Issue::Failure(err.to_string())));
            source.update(cx, |this, cx| {
                if this.buffer.finish(result, this.editor.read(cx).text()) {
                    this.save(false, cx);
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn resolve(&mut self, keep: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.buffer.resolve(keep, self.editor.read(cx).text());
        if keep {
            self.save(false, cx);
        } else {
            self.install(window, cx);
        }
        cx.notify();
    }

    fn toggle_wrap(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.wrap = !self.wrap;
        self.editor
            .update(cx, |state, cx| state.set_soft_wrap(self.wrap, window, cx));
        cx.notify();
    }

    fn find(&mut self, replace: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.preview = false;
        self.show_line = false;
        self.editor.update(cx, |state, cx| {
            state.focus(window, cx);
            state.open_search(replace, cx);
        });
        cx.notify();
    }

    fn prompt_line(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.show_line = true;
        self.preview = false;
        self.line.update(cx, |state, cx| {
            state.focus(window, cx);
            state.select_all(window, cx);
        });
        cx.notify();
    }

    fn go(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let value = self.line.read(cx).value();
        let Some(mut pos) = parse_position(&value) else {
            return;
        };
        self.editor.update(cx, |state, cx| {
            let text = state.text();
            pos.line = pos.line.min(text.lines_len().saturating_sub(1) as u32);
            pos.character = pos.character.min(text.line_len(pos.line as usize) as u32);
            state.set_cursor_position(pos, window, cx);
        });
        self.show_line = false;
        cx.notify();
    }

    fn download(&mut self, cx: &mut Context<Self>) {
        transfer::download(
            self.client.clone(),
            paths::fs("file", &self.path),
            paths::name(&self.path),
            cx,
            |this, result, cx| {
                this.message = transfer::reveal(result, cx);
            },
        );
    }
}

fn parse_position(value: &str) -> Option<Position> {
    let mut parts = value.trim().split(':');
    let row = parts.next()?.parse::<u32>().ok()?.checked_sub(1)?;
    let col = parts
        .next()
        .unwrap_or("1")
        .parse::<u32>()
        .ok()?
        .checked_sub(1)?;
    parts.next().is_none().then(|| Position::new(row, col))
}

#[cfg(test)]
mod tests {
    use super::{Position, parse_position};
    #[test]
    fn line_navigation_uses_one_based_coordinates() {
        assert_eq!(parse_position(" 12:4 "), Some(Position::new(11, 3)));
        assert_eq!(parse_position("1"), Some(Position::new(0, 0)));
        for invalid in ["", "-1", "0", "2:0", "1:2:3", "2:a"] {
            assert_eq!(parse_position(invalid), None);
        }
    }
}
