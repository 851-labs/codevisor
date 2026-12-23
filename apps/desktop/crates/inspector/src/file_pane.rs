use crate::{
    FileRoute, InspectorEvent, InspectorProfile, editor::Source, location::Location, paths,
    review::Review, routes::Routes, tree::Tree, widgets::*,
};
use desktop_core::{Client, navigation::Pane};
use desktop_ui::{column, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName as I;

/// A full-size editor, directory browser, or Git comparison. Subscribe to
/// InspectorEvent on this entity too for navigation from links and the explorer.
pub struct FilePane {
    client: Client,
    cwd: String,
    location: Location,
    profile: Option<InspectorProfile>,
    content: Content,
    routes: Routes,
    explorer: Option<Entity<Tree>>,
    show_explorer: bool,
}

enum Content {
    File(Entity<Source>),
    Review(Entity<Review>),
    Directory(Entity<Tree>),
}

impl Content {
    fn view(&self) -> AnyView {
        match self {
            Self::File(source) => source.clone().into(),
            Self::Review(review) => review.clone().into(),
            Self::Directory(tree) => tree.clone().into(),
        }
    }
}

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

    /// Pass the same profile to all file and review panes for this machine.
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
        let location = Location::new(&cwd, &path);
        let directory = path.is_empty() || path == cwd || path.ends_with(['/', '\\']);
        let content = if diff && !location.saved() {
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
            forward(&review, cx);
            Content::Review(review)
        } else if directory && !location.saved() {
            let tree =
                cx.new(|cx| Tree::open_page(client.clone(), location.path.clone(), window, cx));
            routes(&tree, window, cx);
            forward(&tree, cx);
            Content::Directory(tree)
        } else {
            let profile = profile.filter(|_| !location.saved());
            let mut create = || {
                cx.new(|cx| {
                    Source::new(
                        client.clone(),
                        location.clone(),
                        profile.map(|p| p.draft(&location.path)),
                        window,
                        cx,
                    )
                })
            };
            let source = match profile {
                Some(profile) => profile.document(&location.path, create),
                None => create(),
            };
            let mut toggle = source.read(cx).preview_action();
            cx.observe(&source, move |_, source, cx| {
                let next = source.read(cx).preview_action();
                if next != toggle {
                    toggle = next;
                    cx.notify();
                }
            })
            .detach();
            let closing = source.downgrade();
            cx.on_release(move |_, cx| {
                let _ = closing.update(cx, Source::flush_autosave);
            })
            .detach();
            routes(&source, window, cx);
            forward(&source, cx);
            Content::File(source)
        };
        Self {
            client,
            cwd,
            location,
            profile: profile.cloned(),
            content,
            routes: Routes::default(),
            explorer: None,
            show_explorer: false,
        }
    }

    /// The tab label for a machine file or saved attachment.
    pub fn file_name(path: &str) -> String {
        let file = Location::new("", path);
        match file.name() {
            "" => "Open File".to_owned(),
            name => name.to_owned(),
        }
    }

    /// Apply a confirmed FileRoute::Renamed before updating the host descriptor.
    /// Returns the new absolute path for affected documents, including descendants.
    pub fn follow_rename(
        &mut self,
        from: &str,
        to: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<String> {
        let Content::File(source) = &self.content else {
            return None;
        };
        if self.location.saved() {
            return None;
        }
        let path = paths::renamed(&self.location.path, from, to)?;
        if let Some(profile) = &self.profile
            && !profile.rename_document(&self.location.path, &path, source)
        {
            return None;
        }
        self.location = Location::new("", &path);
        let draft = self.profile.as_ref().map(|profile| profile.draft(&path));
        source.update(cx, |source, cx| {
            source.follow_rename(self.location.clone(), draft, window, cx)
        });
        cx.notify();
        Some(path)
    }

    /// Install the same listener as the inspector for preview, edit and link navigation.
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
        }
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

    /// A one-based line takes precedence over the rendered preview.
    pub fn reveal(&self, line: Option<u32>, rendered: bool, window: &mut Window, cx: &mut App) {
        if let Content::File(source) = &self.content {
            source.update(cx, |source, cx| source.reveal(line, rendered, window, cx));
        }
    }

    /// Bind the initial server review pane, then forward newer navigation records
    /// here without rebuilding the view. Local changes PATCH only its metadata.
    pub fn apply_review(&mut self, pane: &Pane, cx: &mut Context<Self>) {
        if let Content::Review(review) = &self.content {
            review.update(cx, |model, cx| model.apply(pane, cx));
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
                routes(&tree, window, cx);
                forward(&tree, cx);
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
) {
    cx.subscribe_in(child, window, |this, _, route: &FileRoute, window, cx| {
        this.routes.dispatch(route, window, cx)
    })
    .detach();
}

fn forward<T: EventEmitter<InspectorEvent> + 'static>(
    child: &Entity<T>,
    cx: &mut Context<FilePane>,
) {
    cx.subscribe(child, |this, _, event: &InspectorEvent, cx| {
        if matches!(event, InspectorEvent::OpenFile(_)) {
            this.show_explorer = false;
            cx.notify();
        }
        cx.emit(event.clone());
    })
    .detach();
}

impl Render for FilePane {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let browsing = matches!(self.content, Content::Directory(_));
        let title = match &self.content {
            Content::File(_) => self.location.name().to_owned(),
            Content::Directory(_) => "Open File".into(),
            Content::Review(_) if self.location.path == self.cwd => "Changes".into(),
            Content::Review(_) => paths::relative(&self.cwd, &self.location.path),
        };
        let weak = cx.weak_entity();
        let mut bar = row()
            .w_full()
            .h(px(35.))
            .flex_shrink_0()
            .gap(px(5.))
            .px(px(8.))
            .text_size(px(13.))
            .border_b_1()
            .border_color(cx.theme().border)
            .when(!browsing, |s| {
                s.child(
                    tool("explorer", I::PanelLeft, "Open File", cx)
                        .when(self.show_explorer, |s| s.bg(cx.theme().accent))
                        .on_click(cx.listener(|this, _, win, cx| this.toggle_explorer(win, cx))),
                )
            })
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .child(title)
                    .font_weight(FontWeight::SEMIBOLD)
                    .max_w(px(260.)),
            )
            .child(div().flex_1());
        if let Content::File(source) = &self.content
            && let Some(toggle) = source.read(cx).preview_action()
        {
            bar = bar.child(toggle.button(source, cx));
        }
        if !browsing {
            bar = bar.child(
                Button::new("file-actions")
                    .ghost()
                    .small()
                    .icon(I::CircleEllipsis)
                    .tooltip("File Actions")
                    .accessibility_label("File Actions")
                    .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, cx| {
                        let Some(owner) = weak.upgrade() else {
                            return menu;
                        };
                        Self::file_menu(&owner, menu, cx)
                    })
                    .on_open_change(cx.listener(|this, open: &bool, _, cx| {
                        // X11 and Win32 child windows sit above GPUI popups.
                        if cfg!(any(target_os = "linux", target_os = "windows"))
                            && let Content::File(source) = &this.content
                        {
                            source.update(cx, |source, cx| source.cover_media(*open, cx));
                        }
                    })),
            );
        }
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
            .child(bar)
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
                    .child(div().min_w_0().h_full().flex_1().child(self.content.view())),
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
