use super::{Desk, Overlay, Rename, WORKSPACE_TITLE};
use crate::startup::frame::FrameRename;
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::Workspace;
use gpui::{App, Context, Entity, FocusHandle, Focusable, Window};

impl Desk {
    pub(in crate::desk) fn open_frame_rename(
        &mut self,
        content: FocusHandle,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<FrameRename> {
        let workspace = self
            .workspace()
            .filter(|ws| !ws.is_archived && ws.server_id == self.machine.id)
            .context("Rename Workspace requires an active local workspace.")?
            .id
            .clone();
        self.rename_workspace(&workspace, window, cx);
        FrameRename::opened(self.overlay.as_ref(), workspace, content)
    }
}

impl FrameRename {
    fn opened(overlay: Option<&Overlay>, workspace: String, content: FocusHandle) -> Result<Self> {
        Ok(Self {
            dialog: rename_dialog(overlay)?.entity_id(),
            workspace,
            content,
        })
    }

    pub(in crate::desk) fn visible(
        &self,
        overlay: Option<&Overlay>,
        workspace: Option<&Workspace>,
        window: &Window,
        cx: &App,
    ) -> Result<bool> {
        let dialog = rename_dialog(overlay)?;
        let current = workspace
            .filter(|ws| ws.id == self.workspace && !ws.is_archived)
            .context("The workspace selected for Rename changed.")?;
        let rename = dialog.read(cx);
        ensure!(
            dialog.entity_id() == self.dialog
                && rename.title == WORKSPACE_TITLE
                && rename.original == current.name
                && self.content.is_rendered(window),
            "The Rename Workspace dialog or its background changed."
        );
        let field = rename.input.read(cx);
        let focus = field.focus_handle(cx);
        ensure!(
            window.is_window_active()
                && focus.is_focused(window)
                && field.value().as_ref() == current.name
                && field.selected_range() == (0..current.name.len()),
            "Rename Workspace must have the current name focused and selected."
        );
        let bounds = field.input_bounds();
        Ok(focus.is_rendered(window)
            && !bounds.is_empty()
            && window.fully_visible_bounds().contains(&bounds.center()))
    }
}

fn rename_dialog(overlay: Option<&Overlay>) -> Result<Entity<Rename>> {
    overlay
        .and_then(Overlay::dialog)
        .context("Rename Workspace did not open.")
}

#[cfg(test)]
mod tests {
    use super::super::Decision;
    use super::*;
    use gpui::{TestAppContext, div, prelude::*, px, size};
    use serde_json::json;

    struct Surface {
        content: FocusHandle,
        overlay: Option<Overlay>,
        decided: bool,
    }

    impl Surface {
        fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
            let content = cx.focus_handle();
            content.focus(window, cx);
            Self {
                content,
                overlay: None,
                decided: false,
            }
        }

        fn open(
            &mut self,
            workspace: &Workspace,
            window: &mut Window,
            cx: &mut Context<Self>,
        ) -> FrameRename {
            let name = workspace.name.clone();
            let dialog = cx.new(|cx| Rename::new(WORKSPACE_TITLE, "Rename", name, window, cx));
            cx.subscribe(&dialog, |surface, _, _: &Decision, _| {
                surface.decided = true
            })
            .detach();
            self.overlay = Some(Rename::overlay(dialog));
            cx.notify();
            FrameRename::opened(
                self.overlay.as_ref(),
                workspace.id.clone(),
                self.content.clone(),
            )
            .unwrap()
        }
    }

    impl Render for Surface {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            div()
                .size_full()
                .relative()
                .child(div().track_focus(&self.content).child("Conversation"))
                .when_some(self.overlay.as_ref(), |root, overlay| {
                    root.child(overlay.render(window, |_, _, _| {}, cx))
                })
        }
    }

    #[test]
    fn rename_keeps_the_full_name_selected_and_visible_across_resizes_without_submitting() {
        let workspace: Workspace = serde_json::from_value(json!({
            "id":"garden", "projectId":"p", "serverId":"dev", "handle":"w",
            "name":"Jardin 🪴", "isArchived":false, "createdAt":"1"
        }))
        .unwrap();
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (view, cx) = app.add_window_view(Surface::new);
        cx.update(|window, _| window.activate_window());
        cx.run_until_parked();
        let frame = cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            let frame = view.update(cx, |surface, cx| surface.open(&workspace, window, cx));
            let overlay = view.read(cx).overlay.as_ref();
            assert!(
                !frame
                    .visible(overlay, Some(&workspace), window, cx)
                    .unwrap()
            );
            frame
        });
        let input = view.read_with(cx, |surface, cx| {
            rename_dialog(surface.overlay.as_ref())
                .unwrap()
                .read(cx)
                .input
                .clone()
        });

        for viewport in [size(px(980.), px(670.)), size(px(640.), px(420.))] {
            cx.simulate_resize(viewport);
            cx.update(|window, cx| {
                window.draw(cx).clear(cx);
                let surface = view.read(cx);
                let overlay = surface.overlay.as_ref();
                assert!(
                    frame
                        .visible(overlay, Some(&workspace), window, cx)
                        .unwrap()
                );
                assert!(!surface.decided);
                let field = input.read(cx);
                assert!(field.focus_handle(cx).is_focused(window));
                assert_eq!(field.selected_value().as_ref(), "Jardin 🪴");
                let bounds = field.input_bounds();
                assert!(
                    bounds.left() < viewport.center().x && bounds.right() > viewport.center().x
                );
                assert!(bounds.top() >= px(0.) && bounds.bottom() <= viewport.height);
            });
        }

        cx.deactivate_window();
        cx.update(|window, cx| {
            let overlay = view.read(cx).overlay.as_ref();
            assert!(
                frame
                    .visible(overlay, Some(&workspace), window, cx)
                    .is_err()
            );
            window.activate_window();
        });
        cx.run_until_parked();
        cx.update(|window, cx| {
            let visible = |ws: &Workspace, window: &Window, cx: &App| {
                frame.visible(view.read(cx).overlay.as_ref(), Some(ws), window, cx)
            };
            assert!(visible(&workspace, window, cx).unwrap());
            let mut other = workspace.clone();
            other.id = "other".into();
            assert!(visible(&other, window, cx).is_err());
            let mut changed = workspace.clone();
            changed.name = "New name".into();
            assert!(visible(&changed, window, cx).is_err());
            assert!(frame.visible(None, Some(&workspace), window, cx).is_err());
            frame.content.focus(window, cx);
            assert!(visible(&workspace, window, cx).is_err());
            input.focus_handle(cx).focus(window, cx);
            assert!(visible(&workspace, window, cx).unwrap());
            input.update(cx, |field, cx| field.set_selected_range(0..0, cx));
            assert!(visible(&workspace, window, cx).is_err());
            assert_eq!(input.read(cx).selected_range(), 0..0);
        });
    }
}
