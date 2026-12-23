use super::*;
use crate::widgets::copy;

impl Tree {
    fn reveal(&mut self, index: usize, extend: bool, cx: &mut Context<Self>) {
        self.model.select(index, extend, false);
        self.scroll.scroll_to_item(index, ScrollStrategy::Nearest);
        cx.notify();
    }

    fn navigate(&mut self, key: &str, extend: bool, cx: &mut Context<Self>) {
        let Some(last) = self.model.rows.len().checked_sub(1) else {
            return;
        };
        let next = match key {
            "home" => 0,
            "end" => last,
            "up" => self
                .model
                .position()
                .map_or(last, |ix| ix.saturating_sub(1)),
            _ => self.model.position().map_or(0, |ix| (ix + 1).min(last)),
        };
        self.reveal(next, extend, cx);
    }

    fn step(&mut self, key: &str, cx: &mut Context<Self>) {
        let Some(index) = self.model.position() else {
            return;
        };
        let row = &self.model.rows[index];
        let expanded = self.model.open.contains(&row.entry.path);
        let enter = key == "right";
        if row.entry.is_directory && ((enter && !expanded) || (key == "left" && expanded)) {
            self.toggle(row.entry.path.clone(), cx);
        } else if enter {
            if self
                .model
                .rows
                .get(index + 1)
                .is_some_and(|r| r.depth > row.depth)
            {
                self.reveal(index + 1, false, cx);
            }
        } else if let Some(parent) = self.model.index(paths::parent(&row.entry.path)) {
            self.reveal(parent, false, cx);
        }
    }

    fn type_select(&mut self, key: &str, cx: &mut Context<Self>) {
        let key = key.to_lowercase();
        self.typed.push_str(&key);
        let index = self.model.find(&self.typed).or_else(|| {
            self.typed = key;
            self.model.find(&self.typed)
        });
        if let Some(index) = index {
            self.reveal(index, false, cx);
        }
        self.clear_typed = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(750))
                .await;
            let _ = weak.update(cx, |this, _| this.typed.clear());
        }));
    }

    pub(super) fn key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let stroke = &event.keystroke;
        let key = stroke.key.as_str();
        let shortcut = stroke.modifiers.secondary(cx);
        if key == "escape" {
            self.form = None;
            self.message = None;
            if self.model.searching {
                self.search.update(cx, |s, cx| s.set_value("", window, cx));
                self.search(cx);
            }
            self.focus.focus(window, cx);
        } else if self.search.read(cx).focus_handle(cx).is_focused(window)
            || self.field.read(cx).focus_handle(cx).is_focused(window)
        {
            return;
        } else {
            match (shortcut, key) {
                (true, "a") => self.model.select_all(),
                (true, "f") => self.search.update(cx, |s, cx| s.focus(window, cx)),
                (true, "c") => {
                    let paths = self
                        .model
                        .rows
                        .iter()
                        .filter(|r| self.model.selection.contains(&r.entry.path))
                        .map(|r| r.entry.path.as_str())
                        .collect::<Vec<_>>();
                    if !paths.is_empty() {
                        copy(paths.join("\n"), cx);
                    }
                }
                (true, "up") | (false, "right" | "left") => self.step(key, cx),
                (false, "up" | "down" | "home" | "end") => {
                    self.navigate(key, stroke.modifiers.shift, cx)
                }
                (false, "space") | (true, "o" | "down") => {
                    if let Some(index) = self.model.position() {
                        self.activate(index, cx);
                    }
                }
                (false, "enter" | "f2") if self.model.selection.len() == 1 => {
                    if let Some(entry) = self.current() {
                        self.begin(Edit::Rename(entry.path.clone()), window, cx);
                    }
                }
                (true, "backspace" | "delete") | (false, "delete") => {
                    if let Some(entry) = self
                        .current()
                        .filter(|e| self.model.selection.contains(&e.path))
                    {
                        self.delete(self.model.targets(&entry.path), window, cx);
                    }
                }
                (false, _)
                    if key.chars().count() == 1
                        && !stroke.modifiers.alt
                        && !stroke.modifiers.control =>
                {
                    self.type_select(key, cx)
                }
                _ => return,
            }
        }
        cx.stop_propagation();
        cx.notify();
    }
}
