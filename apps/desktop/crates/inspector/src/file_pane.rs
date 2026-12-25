use crate::{
    Document, FileRoute, InspectorEvent, InspectorProfile,
    editor::{Documents, Sessions, Source},
    location::Location,
    paths,
    review::{self, Review},
    routes::Routes,
    tree::Tree,
    widgets::*,
};
use desktop_core::{Client, navigation::Pane};
use desktop_ui::{column, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme,
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName as I;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FileDeleted {
    pub path: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReviewChanged {
    pub metadata: String,
}

pub struct FilePane {
    client: Client,
    cwd: String,
    location: Location,
    profile: Option<InspectorProfile>,
    content: Content,
    sessions: Sessions,
    _bindings: Vec<Subscription>,
    routes: Routes,
    explorer: Option<Entity<Tree>>,
    show_explorer: bool,
    menu_open: bool,
    obscured: bool,
}

enum Content {
    File(Entity<Source>),
    Review(Entity<Review>),
    Directory(Entity<Tree>),
    UnavailableAttachment,
}

impl Content {
    fn bind(&self, window: &mut Window, cx: &mut Context<FilePane>) -> Vec<Subscription> {
        match self {
            Self::File(source) => {
                let document = source.read(cx).document.clone();
                let deleted = cx.subscribe(&document, |pane, doc, event: &FileDeleted, cx| {
                    if let Self::File(source) = &pane.content
                        && source.read(cx).document == doc
                        && source.read(cx).deleted(cx)
                        && FilePane::same_path(&pane.location.path, &event.path)
                    {
                        cx.emit(FileDeleted {
                            path: pane.location.path.clone(),
                        });
                    }
                });
                vec![routes(source, window, cx), forward(source, cx), deleted]
            }
            Self::Review(review) => {
                let changed = cx.subscribe(review, |pane, review, _: &review::Changed, cx| {
                    let review = review.read(cx);
                    let location = Location::new(&pane.cwd, review.path().unwrap_or_default());
                    let metadata = review.metadata();
                    if pane.location.path != location.path {
                        pane.location = location;
                        if pane.show_explorer
                            && let Some(tree) = &pane.explorer
                        {
                            tree.update(cx, |tree, cx| tree.select_file(&pane.location.path, cx));
                        }
                    }
                    cx.emit(ReviewChanged { metadata });
                    cx.notify();
                });
                vec![forward(review, cx), changed]
            }
            Self::Directory(tree) => vec![routes(tree, window, cx), forward(tree, cx)],
            Self::UnavailableAttachment => Vec::new(),
        }
    }

    fn view(&self, cx: &App) -> AnyElement {
        match self {
            Self::File(source) => source.clone().into_any_element(),
            Self::Review(review) => review.clone().into_any_element(),
            Self::Directory(tree) => tree.clone().into_any_element(),
            Self::UnavailableAttachment => hint(
                "Attachment unavailable",
                "Saved chat attachments aren’t available on this runner.",
                I::File,
                cx,
            )
            .into_any_element(),
        }
    }
}

impl EventEmitter<FileDeleted> for FilePane {}
impl EventEmitter<ReviewChanged> for FilePane {}
impl EventEmitter<InspectorEvent> for FilePane {}

impl FilePane {
    pub fn new(
        client: Client,
        cwd: String,
        path: String,
        diff: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::new_with_profile(client, cwd, path, diff, None, window, cx)
    }

    pub fn new_with_profile(
        client: Client,
        cwd: String,
        path: String,
        diff: bool,
        profile: Option<&InspectorProfile>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        crate::keyboard::install(cx);
        let mut location = Location::new(&cwd, &path);
        let directory = path.is_empty() || path == cwd || path.ends_with(['/', '\\']);
        let mut sessions = Sessions::default();
        let content = if !location.available_on(&client) {
            Content::UnavailableAttachment
        } else if diff && !location.saved() {
            let review = cx.new(|cx| {
                Review::new(
                    client.clone(),
                    cwd.clone(),
                    location.path.clone(),
                    profile.cloned(),
                    window,
                    cx,
                )
            });
            if review.read(cx).path().is_none() {
                location.path.clone_from(&cwd);
            }
            Content::Review(review)
        } else if directory && !location.saved() {
            let tree =
                cx.new(|cx| Tree::open_page(client.clone(), location.path.clone(), window, cx));
            Content::Directory(tree)
        } else {
            Content::File(sessions.open(profile, &client, &location, window, cx))
        };
        let bindings = content.bind(window, cx);
        Self {
            sessions,
            _bindings: bindings,
            client,
            cwd,
            location,
            profile: profile.cloned(),
            content,
            routes: Routes::default(),
            explorer: None,
            show_explorer: false,
            menu_open: false,
            obscured: false,
        }
    }

    pub fn in_directory(&self, root: &str) -> bool {
        Self::same_path(&self.cwd, root)
    }

    pub fn deleted(&self, path: &str, cx: &App) -> bool {
        matches!(&self.content, Content::File(source) if source.read(cx).deleted(cx))
            && Self::same_path(&self.location.path, &Self::resolve_path(&self.cwd, path))
    }

    pub fn navigate(&mut self, path: &str, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Content::File(source) = &self.content else {
            return false;
        };
        let location = Location::new(&self.cwd, path);
        if !location.available_on(&self.client) {
            return false;
        }
        if !location.saved() && (path.is_empty() || path == self.cwd || path.ends_with(['/', '\\']))
        {
            return false;
        }
        if !Self::same_path(&location.path, &self.location.path) {
            self.sessions.remember(source.read(cx), cx);
            source.update(cx, |source, cx| source.flush(cx));
            self.content = Content::File(self.sessions.open(
                self.profile.as_ref(),
                &self.client,
                &location,
                window,
                cx,
            ));
            self.location = location;
            self._bindings = self.content.bind(window, cx);
            self.cover(self.obscured, cx);
        }
        self.show_explorer = false;
        cx.notify();
        true
    }

    pub fn sync_recents(&self, recents: &mut crate::FileRecents, root: &str, cx: &mut App) -> bool {
        match &self.content {
            Content::File(source) if source.read(cx).loaded(cx) => {
                recents.record(root, &self.location.path)
            }
            Content::Directory(tree) => {
                tree.update(cx, |tree, cx| tree.set_recents(recents, cx));
                false
            }
            _ => false,
        }
    }

    pub fn follow_rename(
        &mut self,
        from: &str,
        to: &str,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<String> {
        let Content::File(source) = &self.content else {
            return None;
        };
        if self.location.saved() {
            return None;
        }
        let path = paths::renamed(&self.location.path, from, to)?;
        let location = Location::new("", &path);
        let document = source.read(cx).document.clone();
        if !Documents::rename(
            self.profile.as_ref(),
            &document,
            &self.location.path,
            &location,
            cx,
        ) {
            return None;
        }
        self.location = location;
        cx.notify();
        Some(path)
    }

    pub fn on_file_route(
        mut self,
        handler: impl Fn(&FileRoute, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.routes = Routes::new(handler);
        self
    }

    fn visible_tree(&self) -> Option<&Entity<Tree>> {
        match &self.content {
            Content::Directory(tree) => Some(tree),
            _ if self.show_explorer => self.explorer.as_ref(),
            _ => None,
        }
    }

    pub fn focus(&self, window: &mut Window, cx: &mut App) {
        if let Some(tree) = self.visible_tree() {
            tree.update(cx, |tree, cx| tree.focus_search(window, cx));
        } else if let Content::File(source) = &self.content {
            source.update(cx, |source, cx| source.focus(window, cx));
        } else if let Content::Review(review) = &self.content {
            review.focus_handle(cx).focus(window, cx);
        }
    }

    pub fn can_find(&self, cx: &App) -> bool {
        self.visible_tree().is_some()
            || matches!(&self.content, Content::File(source) if source.read(cx).can_find(cx))
    }

    pub fn find(&self, window: &mut Window, cx: &mut App) {
        if let Content::File(source) = &self.content
            && self.visible_tree().is_none()
        {
            source.update(cx, |source, cx| source.find(false, window, cx));
        } else {
            self.focus(window, cx);
        }
    }

    pub fn can_dispatch_document(&self, command: Document, cx: &App) -> bool {
        matches!(&self.content, Content::File(source) if source.read(cx).can_dispatch(command, cx))
    }

    pub fn dispatch_document(&self, command: Document, window: &mut Window, cx: &mut App) -> bool {
        let Content::File(source) = &self.content else {
            return false;
        };
        source.update(cx, |source, cx| source.dispatch(command, window, cx))
    }

    pub fn reveal(&self, line: Option<u32>, rendered: bool, window: &mut Window, cx: &mut App) {
        if let Content::File(source) = &self.content {
            source.update(cx, |source, cx| source.reveal(line, rendered, window, cx));
        }
    }

    pub fn apply_review(&mut self, pane: &Pane, cx: &mut Context<Self>) {
        if let Content::Review(review) = &self.content {
            review.update(cx, |model, cx| model.apply(pane, cx));
        }
    }

    pub fn review_metadata(&self, cx: &App) -> Option<String> {
        let Content::Review(review) = &self.content else {
            return None;
        };
        Some(review.read(cx).metadata())
    }

    pub fn set_uncommitted(&mut self, cx: &mut Context<Self>) {
        if let Content::Review(review) = &self.content {
            review.update(cx, |model, cx| model.set_uncommitted(cx));
        }
    }

    pub fn set_project_base(&mut self, base: Option<String>, cx: &mut Context<Self>) {
        if let Content::Review(review) = &self.content {
            review.update(cx, |model, cx| model.set_project_base(base, cx));
        }
    }

    fn file_menu(owner: &Entity<Self>, mut menu: PopupMenu, cx: &App) -> PopupMenu {
        let pane = owner.read(cx);
        let item =
            |title: &'static str,
             icon: I,
             action: fn(&mut FilePane, &mut Window, &mut Context<FilePane>)| {
                let weak = owner.downgrade();
                PopupMenuItem::new(title)
                    .icon(icon)
                    .on_click(move |_, window, cx| {
                        let _ = weak.update(cx, |this, cx| action(this, window, cx));
                    })
            };
        if let Content::File(source) = &pane.content {
            menu = Source::menu(source, menu, cx);
            if !pane.location.saved() {
                menu = menu.item(item("View Changes", I::GitCompare, |this, _, cx| {
                    cx.emit(InspectorEvent::OpenDiff(this.location.path.clone()));
                }));
            }
        }
        if let Content::Review(review) = &pane.content {
            menu = menu.action_context(review.focus_handle(cx));
        }
        menu = menu.item(
            item("Open File…", I::FolderOpen, Self::toggle_explorer).checked(pane.show_explorer),
        );
        if !pane.location.saved() {
            menu = menu
                .item(item("Copy Path", I::Copy, |this, _, cx| {
                    copy(this.location.path.clone(), cx)
                }))
                .item(item(
                    "Insert Path in Chat",
                    I::MessageSquarePlus,
                    |this, _, cx| {
                        cx.emit(InspectorEvent::Insert(paths::relative(
                            &this.cwd,
                            &this.location.path,
                        )));
                    },
                ));
        }
        menu
    }

    fn toggle_explorer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.content, Content::Directory(_)) {
            return;
        }
        self.show_explorer = !self.show_explorer;
        if self.show_explorer {
            if let Some(explorer) = &self.explorer {
                explorer.update(cx, |tree, cx| tree.refresh(cx));
            } else {
                let tree =
                    cx.new(|cx| Tree::new(self.client.clone(), self.cwd.clone(), window, cx));
                routes(&tree, window, cx).detach();
                forward(&tree, cx).detach();
                self.explorer = Some(tree);
            }
            if let Some(tree) = &self.explorer
                && !self.location.saved()
            {
                tree.update(cx, |tree, cx| tree.select_file(&self.location.path, cx));
            }
        }
        self.focus(window, cx);
        cx.notify();
    }
}

fn routes<T: EventEmitter<FileRoute> + 'static>(
    child: &Entity<T>,
    window: &mut Window,
    cx: &mut Context<FilePane>,
) -> Subscription {
    cx.subscribe_in(child, window, |this, _, route: &FileRoute, window, cx| {
        this.routes.dispatch(route, window, cx)
    })
}

fn forward<T: EventEmitter<InspectorEvent> + 'static>(
    child: &Entity<T>,
    cx: &mut Context<FilePane>,
) -> Subscription {
    cx.subscribe(child, |this, _, event: &InspectorEvent, cx| {
        if matches!(event, InspectorEvent::OpenFile(_)) {
            this.show_explorer = false;
            cx.notify();
        }
        cx.emit(event.clone());
    })
}

impl FilePane {
    pub fn title(&self) -> String {
        match &self.content {
            Content::File(_) | Content::UnavailableAttachment => self.location.name().to_owned(),
            Content::Directory(_) => "Open File".into(),
            Content::Review(_) if self.location.path == self.cwd => "Changes".into(),
            Content::Review(_) => paths::relative(&self.cwd, &self.location.path),
        }
    }

    pub fn cover(&mut self, covered: bool, cx: &mut Context<Self>) {
        self.obscured = covered;
        if let Content::File(source) = &self.content {
            source.update(cx, |source, cx| {
                source.cover_media(self.obscured || self.menu_open, cx)
            });
        }
    }

    pub fn controls(&self, cx: &Context<Self>) -> Option<AnyElement> {
        if matches!(self.content, Content::Directory(_)) {
            return None;
        }
        let weak = cx.weak_entity();
        let mut bar = row()
            .id("file-controls")
            .map(desktop_ui::titlebar_control)
            .h(px(38.))
            .flex_none()
            .rounded_full()
            .px(px(3.))
            .border_1()
            .border_color(cx.theme().border.opacity(0.72))
            .bg(cx.theme().background)
            .shadow_sm();
        if let Content::File(source) = &self.content
            && let Some(toggle) = source.read(cx).preview_action(cx)
        {
            bar = bar.child(toggle.button(source, cx));
        }
        Some(
            bar.child(
                Button::new("file-actions")
                    .ghost()
                    .rounded_full()
                    .w(px(36.))
                    .icon(I::CircleEllipsis)
                    .tooltip("File Actions")
                    .accessibility_label("File Actions")
                    .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, window, cx| {
                        let Some(owner) = weak.upgrade() else {
                            return menu;
                        };
                        Self::file_menu(&owner, menu, cx)
                            .scrollable(true)
                            .max_h(window.viewport_size().height * 0.85)
                    })
                    .on_open_change(cx.listener(|this, open: &bool, _, cx| {
                        this.menu_open = *open;
                        this.cover(this.obscured, cx);
                    })),
            )
            .into_any_element(),
        )
    }
}

impl Render for FilePane {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        column()
            .id("file-pane")
            .size_full()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .on_key_down(cx.listener(|this, event: &KeyDownEvent, win, cx| {
                if event.keystroke.key == "o"
                    && event.keystroke.modifiers == Modifiers::secondary_key(cx)
                    && !matches!(this.content, Content::Directory(_))
                {
                    this.toggle_explorer(win, cx);
                    cx.stop_propagation();
                }
            }))
            .child(
                row()
                    .w_full()
                    .min_h_0()
                    .flex_1()
                    .items_stretch()
                    .when(self.show_explorer, |s| {
                        s.when_some(self.explorer.clone(), |s, tree| {
                            s.child(
                                div()
                                    .w(px(265.))
                                    .max_w(relative(0.5))
                                    .h_full()
                                    .pt(px(8.))
                                    .border_r_1()
                                    .border_color(cx.theme().border)
                                    .child(tree),
                            )
                        })
                    })
                    .child(
                        div()
                            .min_w_0()
                            .h_full()
                            .flex_1()
                            .child(self.content.view(cx)),
                    ),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::FilePane;

    #[test]
    fn tab_titles_distinguish_directory_pickers_from_files_and_saved_copies() {
        for path in ["", "/project/", r"C:\work\"] {
            assert_eq!(FilePane::file_name(path), "Open File");
        }
        assert_eq!(FilePane::file_name("/project/README.md"), "README.md");
        assert_eq!(
            FilePane::file_name("https://attachments.codevisor.invalid/id?name=a%20b.pdf"),
            "a b.pdf"
        );
    }
}
