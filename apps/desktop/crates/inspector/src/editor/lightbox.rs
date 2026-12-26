use super::*;
use crate::{FilePane, InspectorProfile, document::Snapshot, paths};
use desktop_media::document::{PageAction, PageLink, PageState, WorkspacePage};

pub struct WorkspaceFile<'a> {
    pub root: &'a str,
    pub path: &'a str,
    pub line: Option<u32>,
}

pub(super) struct Lightbox {
    page: WeakEntity<WorkspacePage>,
    path: String,
    editing: bool,
    current: Box<dyn Fn(&App) -> bool>,
}

fn workspace_path(root: &str, path: &str) -> Option<String> {
    let windows = paths::windows(root);
    if root.starts_with(r"\\")
        || root.starts_with("//")
        || (!windows && !root.starts_with('/'))
        || root.chars().any(char::is_control)
        || root.trim_end_matches(['/', '\\']).len() <= if windows { 2 } else { 0 }
        || path.starts_with("~/")
        || path.starts_with('\\')
        || path.contains(':') && !paths::windows(path)
        || path.ends_with(['/', '\\'])
    {
        return None;
    }
    let FileRoute::Reveal { path, .. } = FileRoute::from_document(root, path, None)? else {
        return None;
    };
    if paths::windows(&path) != windows {
        return None;
    }
    let relative = paths::relative(root, &path);
    if relative.is_empty() || relative.starts_with('/') || paths::windows(&relative) {
        return None;
    }
    if windows && relative.split('/').any(|part| part.ends_with([' ', '.'])) {
        return None;
    }
    Some(path)
}

fn edit_target(path: &str, base: &Snapshot, issue: Option<&Issue>) -> bool {
    base.writable
        && base.content.is_some()
        && FilePane::same_path(path, &base.path)
        && match issue {
            None => true,
            Some(Issue::Conflict(latest)) => FilePane::same_path(path, &latest.path),
            Some(Issue::Failure(_) | Issue::Missing) => false,
        }
}

impl InspectorProfile {
    pub fn open_lightbox(
        &self,
        client: &Client,
        file: WorkspaceFile<'_>,
        current: impl Fn(&App) -> bool + 'static,
        window: &mut Window,
        cx: &mut App,
    ) -> Option<Entity<WorkspacePage>> {
        if !self.active() || client.is_runner() {
            return None;
        }
        let path = workspace_path(file.root, file.path)?;
        let location = Location::new("", &path);
        if location.saved() || Kind::media(location.name()).is_some() {
            return None;
        }
        let doc = Documents::open(Some(self), client, &location, cx);
        if doc.read(cx).client.connection_id() != client.connection_id() {
            return None;
        }
        crate::keyboard::install(cx);
        let source = cx.new(|cx| Source::new(doc, None, window, cx));
        let page = cx.new(|cx| {
            cx.observe(&source, |page: &mut WorkspacePage, source, cx| {
                let state = source.read(cx).page_state(cx);
                if page.state != state {
                    page.state = state;
                    cx.notify();
                }
            })
            .detach();
            WorkspacePage {
                view: source.clone().into(),
                state: source.read(cx).page_state(cx),
            }
        });
        source.update(cx, |source, cx| {
            source.lightbox = Some(Lightbox {
                page: page.downgrade(),
                path,
                editing: false,
                current: Box::new(current),
            });
            cx.subscribe_in(
                &page,
                window,
                |source, _, action: &PageAction, window, cx| {
                    source.apply_page_action(*action, window, cx);
                },
            )
            .detach();
            source.reveal(file.line, file.line.is_none(), window, cx);
            if media::Preview::document(source.location.name()) == Some(media::Preview::Html) {
                source.focus(window, cx);
            }
        });
        Some(page)
    }
}

impl Source {
    fn page_state(&self, cx: &App) -> PageState {
        PageState {
            can_edit: self.lightbox_writable(cx),
            editing: self.lightbox.as_ref().is_some_and(|page| page.editing),
            preview: (self.can_preview() && self.has_text(cx)).then_some(self.preview),
        }
    }

    fn lightbox_writable(&self, cx: &App) -> bool {
        let Some(page) = &self.lightbox else {
            return false;
        };
        let doc = self.document.read(cx);
        let buffer = &doc.content.buffer;
        doc.active()
            && doc.content.seen
            && FilePane::same_path(&page.path, &doc.location.path)
            && buffer
                .base
                .as_deref()
                .is_some_and(|base| edit_target(&page.path, base, buffer.issue.as_ref()))
    }

    pub(super) fn editing_allowed(&self, cx: &App) -> bool {
        self.lightbox
            .as_ref()
            .is_none_or(|page| page.editing && self.lightbox_writable(cx))
    }

    pub(super) fn current_page(&self, cx: &App) -> bool {
        self.lightbox.as_ref().is_none_or(|page| (page.current)(cx))
    }

    pub(super) fn lightbox_link(&self, link: PageLink, cx: &mut App) {
        if let Some(page) = &self.lightbox {
            let _ = page.page.update(cx, |_, cx| cx.emit(link));
        }
    }

    pub(super) fn stop_editing(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if !self.lightbox.as_ref().is_some_and(|page| page.editing) {
            return false;
        }
        self.apply_page_action(PageAction::StopEditing, window, cx);
        true
    }

    fn apply_page_action(
        &mut self,
        action: PageAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let state = self.page_state(cx);
        let Some(page) = self.lightbox.as_mut() else {
            return;
        };
        match action {
            PageAction::Cover(covered) => {
                self.cover_media(covered, cx);
                return;
            }
            PageAction::StartEditing if state.can_edit && !state.editing && (page.current)(cx) => {
                page.editing = true;
                self.show_source();
            }
            PageAction::StopEditing if state.editing => {
                page.editing = false;
                self.cancel_find_navigation();
                self.flush(cx);
                self.show_line = false;
                self.reviewing = None;
                self.preview = self.can_preview();
                self.update_media(window, cx);
            }
            PageAction::TogglePreview if !state.editing && state.preview.is_some() => {
                self.toggle_preview(window, cx);
                return;
            }
            _ => return,
        }
        self.focus(window, cx);
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::{FilePane, Issue, Snapshot, edit_target, workspace_path};

    #[test]
    fn lightbox_resolves_only_files_inside_a_real_working_directory() {
        assert_eq!(
            workspace_path("/work/demo", "src/../Note.md").as_deref(),
            Some("/work/demo/Note.md")
        );
        assert_eq!(
            workspace_path("/work/demo/", "/work/demo/Note.md").as_deref(),
            Some("/work/demo/Note.md")
        );
        for path in [
            "",
            ".",
            "../outside",
            "x/../../secret",
            "/work/demo2/sibling",
            "/work/demo",
            "~/notes",
            "drafts/",
            "file:///work/demo/Note.md",
            "https://attachments.codevisor.invalid/id?name=doc.txt",
            "C:/test/a.txt",
            "//server/share/test",
            "hi\nthere",
        ] {
            assert_eq!(workspace_path("/work/demo", path), None, "{path}");
        }
        for root in ["", "/", "relative", "C:/", r"\\host\share\folder"] {
            assert_eq!(workspace_path(root, "note.md"), None, "{root}");
        }
    }

    #[test]
    fn remote_drive_paths_use_the_machine_conventions() {
        let work = r"C:\Work\app";
        for path in ["notes/a.md", r"notes\a.md", "c:/work/app/notes/a.md"] {
            assert!(FilePane::same_path(
                &workspace_path(work, path).unwrap(),
                r"C:\Work\app\notes\a.md"
            ));
        }
        for path in [
            "D:/work/app/a",
            r"c:\work\app-2\a.md",
            r"..\notes",
            "a.txt:stream",
            "test. /A",
            r"\\server\share\notes",
        ] {
            assert!(workspace_path(work, path).is_none(), "{path}");
        }
    }

    #[test]
    fn a_redirected_or_unwritable_document_never_enables_editing() {
        let path = "/repo/notes.md";
        let mut base = Snapshot {
            path: path.into(),
            version: "1".into(),
            content: Some(String::new()),
            reason: None,
            writable: true,
            size: 0,
        };
        assert!(edit_target(path, &base, None));
        assert!(!edit_target(path, &base, Some(&Issue::Missing)));
        let mut next = base.clone();
        next.path = "/private/note".into();
        assert!(!edit_target(path, &base, Some(&Issue::Conflict(next))));
        assert!(!edit_target("/repo/symlink", &base, None));
        base.writable = false;
        assert!(!edit_target(path, &base, None));
        base.writable = true;
        base.content = None;
        assert!(!edit_target(path, &base, None));
    }
}
