use super::{File, Phase, Source, TranscriptPane, Viewer, panel::control};
use crate::attachment::Preview;
use desktop_media::document::{PageAction, PageLink, PageState, WorkspacePage};
use gpui::{App, Context, Entity, Window};
use gpui_component::button::Button;
use gpui_kit_assets::IconName as I;

pub type OpenWorkspacePage =
    dyn Fn(&str, Option<u32>, &mut Window, &mut App) -> Option<Entity<WorkspacePage>>;

impl TranscriptPane {
    pub fn set_workspace_opener(&mut self, open: Box<OpenWorkspacePage>) {
        self.workspace_opener = Some(open);
    }

    pub(super) fn load_workspace_page(
        &self,
        file: &File,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Phase> {
        let Source::Path { session, path } = &file.source else {
            return None;
        };
        if file.preview != Preview::Text
            || session != &self.session_id
            || self.host.is_none()
            || self.subagent.is_some()
            || self.bot_thread.is_reader()
            || self.bot_read_only()
            || self.client.is_runner()
        {
            return None;
        }
        let page = self.workspace_opener.as_ref()?(path, file.line, window, cx)?;
        cx.observe(&page, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&page, window, |pane, page, link: &PageLink, window, cx| {
            let Some(viewer) = &pane.media.viewer else {
                return;
            };
            if viewer.page() == Some(page) {
                pane.document_link(link, window, cx);
            }
        })
        .detach();
        Some(Phase::Workspace(page))
    }

    pub(crate) fn workspace_page(&self) -> Option<&Entity<WorkspacePage>> {
        self.media.viewer.as_ref().and_then(Viewer::page)
    }

    pub(super) fn edit_control(&self, viewer: &Viewer, cx: &Context<Self>) -> Option<Button> {
        let page = viewer.page()?;
        let state = page.read(cx).state;
        let (title, glyph, action) = edit_action(state, self.bot_read_only())?;
        let id = page.entity_id();
        Some(
            control("lightbox-edit", title, glyph, cx).on_click(cx.listener(
                move |pane, _, _, cx| {
                    let Some(current) = pane.media.viewer.as_ref().and_then(Viewer::page) else {
                        return;
                    };
                    if current.entity_id() == id
                        && edit_action(current.read(cx).state, pane.bot_read_only())
                            .is_some_and(|(_, _, next)| action == next)
                    {
                        current.update(cx, |_, cx| cx.emit(action));
                    }
                },
            )),
        )
    }
}

impl Viewer {
    pub(crate) fn page(&self) -> Option<&Entity<WorkspacePage>> {
        match &self.phase {
            Phase::Workspace(page) => Some(page),
            _ => None,
        }
    }
}

fn edit_action(state: PageState, read_only: bool) -> Option<(&'static str, I, PageAction)> {
    if state.editing {
        let title = if state.preview.is_some() {
            "Show Preview"
        } else {
            "Stop Editing"
        };
        Some((title, I::Eye, PageAction::StopEditing))
    } else if state.can_edit && !read_only {
        Some(("Edit", I::Pencil, PageAction::StartEditing))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::{PageAction, PageState, edit_action};

    #[test]
    fn editing_requires_an_explicit_action_and_can_always_be_stopped() {
        let mut page = PageState {
            editing: false,
            can_edit: false,
            preview: Some(true),
        };
        assert!(edit_action(page, false).is_none());
        page.can_edit = true;
        assert!(edit_action(page, true).is_none());
        assert_eq!(
            edit_action(page, false).unwrap().2,
            PageAction::StartEditing
        );
        page.editing = true;
        page.can_edit = false;
        page.preview = Some(false);
        assert_eq!(edit_action(page, true).unwrap().0, "Show Preview");
        page.preview = None;
        assert_eq!(edit_action(page, false).unwrap().0, "Stop Editing");
    }
}
