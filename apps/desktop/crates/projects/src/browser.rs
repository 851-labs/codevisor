mod directory;
mod keys;
mod trail;
mod view;

use desktop_ui::run;
use gpui::{App, Context, Entity, EventEmitter, FocusHandle, Focusable, Task, Window};
use gpui_component::input::InputState;

use self::{directory::Directory, trail::Trail};
use crate::{
    paths,
    routes::Route,
    widgets::{field, focus},
};

pub(crate) struct Browser {
    route: Route,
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

pub(crate) enum FolderEvent {
    Cancel,
    Choose(String),
}

impl EventEmitter<FolderEvent> for Browser {}

impl Browser {
    pub fn new(route: Route, start: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let path = field("Go to folder", window, cx);
        let name = field("Name", window, cx);
        cx.subscribe_in(&path, window, Self::on_input).detach();
        cx.subscribe_in(&name, window, Self::on_input).detach();
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        let mut browser = Self {
            route,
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

        browser.list(start.into(), Destination::Open, cx);
        browser
    }

    fn list(&mut self, path: String, action: Destination, cx: &mut Context<Self>) {
        if self.writing.is_some() {
            return;
        }
        let route = self.route.clone();
        let hidden = self.hidden;
        let requested = path.clone();
        self.error = None;
        self.loading = Some(run(
            cx,
            async move { Directory::list(route.verified().await?, &path, hidden).await },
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
                    Destination::Child => {
                        if !this.trail.append(&requested, listing) {
                            this.error = Some("The server returned a different folder.".into());
                        }
                    }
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
        cx.notify();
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
        let paths = self.trail.reload_paths();
        let route = self.route.clone();
        let hidden = !self.hidden;
        self.error = None;
        self.loading = Some(run(
            cx,
            async move { directory::reload(route.verified().await?, paths, hidden).await },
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
            cx.emit(FolderEvent::Cancel);
        } else {
            self.show_browser();
            cx.notify();
        }
    }

    fn go(&mut self, cx: &mut Context<Self>) {
        let input = self.path.read(cx).value();
        let Some(path) = paths::browse_path(&input) else {
            self.error = Some("Enter an absolute path or ~ for the home folder.".into());
            cx.notify();
            return;
        };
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
        let route = self.route.clone();
        let hidden = self.hidden;
        self.error = None;
        self.writing = Some(run(
            cx,
            async move {
                let created = directory::mkdir(route.verified().await?, &path).await?;
                let client = route.checked()?;
                let (parent, child) = tokio::join!(
                    Directory::list(client, &parent, hidden),
                    Directory::list(client, &created, hidden),
                );
                Ok((created, parent, child))
            },
            |this, result, _| {
                this.writing = None;
                match result {
                    Ok((created, parent, child)) => {
                        this.show_browser();
                        this.trail.select_created(created.clone(), parent.ok());
                        if !child.is_ok_and(|listing| this.trail.append(&created, listing)) {
                            this.error =
                                Some("Folder created. Its contents couldn’t be loaded.".into());
                        }
                    }
                    Err(err) => this.error = Some(err.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn retry_child(&mut self, cx: &mut Context<Self>) {
        if !self.busy()
            && self.mode == Mode::Browse
            && self.trail.directory().is_none()
            && let Some(path) = self.trail.path()
        {
            self.list(path.to_owned(), Destination::Child, cx);
        }
    }

    fn choose(&mut self, cx: &mut Context<Self>) {
        if self.busy() || self.mode != Mode::Browse {
            return;
        }
        if self.route.live()
            && let Some(path) = self.trail.chosen()
        {
            cx.emit(FolderEvent::Choose(path.to_owned()));
        }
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
