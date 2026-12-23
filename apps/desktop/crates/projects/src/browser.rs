mod directory;
mod trail;
mod view;

use desktop_core::Client;
use desktop_ui::run;
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, KeyDownEvent, Task, Window,
};
use gpui_component::input::{InputEvent, InputState};

use self::{directory::Directory, trail::Trail};
use crate::{
    catalog,
    picker::AddEvent,
    widgets::{field, focus},
};

pub(crate) struct Browser {
    client: Client,
    focus: FocusHandle,
    restore_focus: bool,
    path: Entity<InputState>,
    name: Entity<InputState>,
    mode: Mode,
    trail: Trail,
    hidden: bool,
    loading: Option<Task<()>>,
    writing: Option<Task<()>>,
    error: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Browse,
    GoTo,
    Create,
}

enum Destination {
    Open,
    Child,
    Parent,
}

impl EventEmitter<AddEvent> for Browser {}

impl Browser {
    pub fn new(client: Client, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let path = field("Go to folder", window, cx);
        let name = field("Name", window, cx);
        cx.subscribe_in(&path, window, Self::on_input).detach();
        cx.subscribe_in(&name, window, Self::on_input).detach();
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        let mut browser = Self {
            client,
            focus,
            restore_focus: false,
            path,
            name,
            mode: Mode::Browse,
            trail: Trail::default(),
            hidden: false,
            loading: None,
            writing: None,
            error: None,
        };

        let url = url::Url::parse(browser.client.base_url()).ok();
        let local = matches!(
            url.as_ref().and_then(url::Url::host_str),
            Some("127.0.0.1" | "localhost" | "[::1]")
        );
        let start = if local { "~" } else { "/" };
        browser.list(start.into(), Destination::Open, cx);
        browser
    }

    fn list(&mut self, path: String, action: Destination, cx: &mut Context<Self>) {
        if self.writing.is_some() {
            return;
        }
        let client = self.client.clone();
        let hidden = self.hidden;
        let requested = path.clone();
        self.error = None;
        // Replacing the task cancels the previous read and its GPUI update.
        self.loading = Some(run(
            cx,
            async move { Directory::list(&client, &path, hidden).await },
            move |this, result, _| {
                this.loading = None;
                let listing = match result {
                    Ok(listing) => listing,
                    Err(err) => {
                        this.error = Some(err.to_string());
                        return;
                    }
                };
                match action {
                    Destination::Open => {
                        this.trail.replace(vec![listing]);
                        this.show_browser();
                    }
                    Destination::Child => this.trail.append(&requested, listing),
                    Destination::Parent => this.trail.prepend(listing),
                }
            },
        ));
        cx.notify();
    }

    fn select(&mut self, column: usize, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        if self.writing.is_some() || self.mode == Mode::Create {
            return;
        }
        self.mode = Mode::Browse;
        window.focus(&self.focus, cx);
        if let Some(path) = self.trail.select(column, index) {
            self.list(path, Destination::Child, cx);
        }
    }

    fn up(&mut self, cx: &mut Context<Self>) {
        if let Some(parent) = self
            .trail
            .columns
            .first()
            .and_then(|col| col.listing.parent.clone())
        {
            self.list(parent, Destination::Parent, cx);
        }
    }

    fn toggle_hidden(&mut self, cx: &mut Context<Self>) {
        if self.busy() || self.mode != Mode::Browse {
            return;
        }
        let paths = self
            .trail
            .columns
            .iter()
            .map(|col| col.listing.path.clone())
            .collect();
        let client = self.client.clone();
        let hidden = !self.hidden;
        self.error = None;
        self.loading = Some(run(
            cx,
            async move { directory::reload(&client, paths, hidden).await },
            move |this, result, _| {
                this.loading = None;
                match result {
                    Ok(listings) => {
                        this.trail.replace(listings);
                        this.hidden = hidden;
                    }
                    Err(err) => this.error = Some(err.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn busy(&self) -> bool {
        self.loading.is_some() || self.writing.is_some()
    }

    fn edit(&mut self, mode: Mode, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let (input, initial) = match mode {
            Mode::GoTo => (&self.path, self.trail.path().unwrap_or("")),
            Mode::Create if self.trail.directory().is_some() => (&self.name, ""),
            _ => return,
        };
        self.error = None;
        self.mode = mode;
        input.update(cx, |state, cx| {
            state.set_value(initial.to_owned(), window, cx);
            state.select_all(window, cx);
        });
        focus(input, window, cx);
        cx.notify();
    }

    fn show_browser(&mut self) {
        self.mode = Mode::Browse;
        self.restore_focus = true;
        self.error = None;
    }

    fn cancel(&mut self, cx: &mut Context<Self>) {
        if self.writing.is_some() {
            return;
        }
        self.loading = None;
        if self.mode == Mode::Browse {
            cx.emit(AddEvent::Cancel);
        } else {
            self.show_browser();
            cx.notify();
        }
    }

    fn go(&mut self, cx: &mut Context<Self>) {
        let input = self.path.read(cx).value();
        let path = input.trim();
        if path.is_empty() {
            self.error = Some("Enter an absolute path or ~ for the home folder.".into());
            cx.notify();
            return;
        }
        self.list(path.into(), Destination::Open, cx);
    }

    fn create(&mut self, cx: &mut Context<Self>) {
        if self.busy() || self.mode != Mode::Create {
            return;
        }
        let Some(directory) = self.trail.directory() else {
            return;
        };
        let path = match directory.child_path(&self.name.read(cx).value()) {
            Ok(path) => path,
            Err(err) => {
                self.error = Some(err.to_string());
                cx.notify();
                return;
            }
        };
        let parent = directory.path.clone();
        let client = self.client.clone();
        let hidden = self.hidden;
        self.error = None;
        self.writing = Some(run(
            cx,
            async move {
                let created = directory::mkdir(&client, &path).await?;
                let (parent, child) = tokio::join!(
                    Directory::list(&client, &parent, hidden),
                    Directory::list(&client, &created, hidden),
                );
                Ok((parent, child))
            },
            |this, result, _| {
                this.writing = None;
                match result {
                    Ok((parent, child)) => {
                        this.show_browser();
                        match child {
                            Ok(created) => this.trail.reveal(parent.ok(), created),
                            Err(err) => {
                                this.error = Some(format!(
                                    "Folder created, but it couldn't be opened. {err}"
                                ))
                            }
                        }
                    }
                    Err(err) => this.error = Some(err.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn choose(&mut self, cx: &mut Context<Self>) {
        if self.busy() || self.mode != Mode::Browse {
            return;
        }
        let Some(directory) = self.trail.directory() else {
            return;
        };
        let path = directory.path.clone();
        let client = self.client.clone();
        self.error = None;
        self.writing = Some(run(
            cx,
            async move { catalog::add_folder(&client, &path).await },
            |this, result, cx| {
                this.writing = None;
                match result {
                    Ok(project) => cx.emit(AddEvent::Added(project)),
                    Err(err) => this.error = Some(err.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn on_input(
        &mut self,
        input: &Entity<InputState>,
        event: &InputEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            InputEvent::PressEnter { .. } if input == &self.name => self.create(cx),
            InputEvent::PressEnter { .. } if self.mode == Mode::GoTo => self.go(cx),
            InputEvent::Change => {
                self.error = None;
                if self.mode == Mode::GoTo {
                    self.loading = None;
                }
                cx.notify();
            }
            _ => {}
        }
    }

    fn on_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let modifiers = event.keystroke.modifiers;
        let key = event.keystroke.key.as_str();
        if key == "escape" {
            self.cancel(cx);
        } else if self.mode == Mode::Browse && self.writing.is_none() {
            match (key, modifiers.secondary(cx), modifiers.shift) {
                ("g", true, true) => self.edit(Mode::GoTo, window, cx),
                ("n", true, true) => self.edit(Mode::Create, window, cx),
                ("." | ">", true, true) => self.toggle_hidden(cx),
                ("up", true, false) if !self.busy() => self.up(cx),
                ("enter", false, false) if !event.is_held => self.choose(cx),
                ("up" | "down" | "left" | "right", false, false) => {
                    if let Some(path) = self.trail.move_selection(key) {
                        self.list(path, Destination::Child, cx);
                    }
                    cx.notify();
                }
                _ => return,
            }
        } else {
            return;
        }
        cx.stop_propagation();
    }
}

impl Focusable for Browser {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        match self.mode {
            Mode::Browse => self.focus.clone(),
            Mode::GoTo => self.path.focus_handle(cx),
            Mode::Create => self.name.focus_handle(cx),
        }
    }
}
