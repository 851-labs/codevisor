use super::{Desk, Frame, FrameFind, FrameOverlay, FramePalette, Side};
use crate::{desk::Command, overlay::Overlay, picker::Palette};
use anyhow::{Context as _, Result, ensure};
use gpui::{App, Context, Entity, FocusHandle, Window};
use gpui_component::WindowExt;

impl Desk {
    pub(crate) fn open_frame_overlay(
        &mut self,
        spec: &Frame,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<FrameOverlay> {
        ensure!(
            spec.matches_worktree(&self.client) && self.frame_unobscured(window, cx),
            "The worktree cannot open the requested overlay."
        );
        let content = window.focused(cx).context("Missing worktree focus.")?;
        if spec.go_to_line {
            ensure!(
                self.dispatch_document(desktop_inspector::Document::GoToLine, window, cx),
                "Go to Line is unavailable for this file."
            );
            let field = window
                .focused(cx)
                .filter(|focus| *focus != content)
                .context("Go to Line did not take focus.")?;
            return Ok(FrameOverlay::Line(field));
        }
        if spec.wants_find() {
            self.perform(Command::Find, window, cx);
            return FrameFind::opened(content, window, cx).map(FrameOverlay::Find);
        }
        if spec.rename {
            return self
                .open_frame_rename(content, window, cx)
                .map(FrameOverlay::Rename);
        }
        self.toggle_command_palette(window, cx);
        FramePalette::opened(self.overlay.as_ref(), content, window, cx).map(FrameOverlay::Palette)
    }

    pub(super) fn frame_overlay_visible(
        &self,
        overlay: &FrameOverlay,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<bool> {
        ensure!(
            self.visible
                && !self.account_visible
                && self.context_menu.is_none()
                && !cx.has_active_drag()
                && !window.has_active_prompt()
                && window.has_active_dialog(cx) == matches!(overlay, FrameOverlay::Line(_)),
            "The requested overlay is obscured."
        );
        match overlay {
            FrameOverlay::Line(field) => {
                let Some(super::Content::File(pane, file)) =
                    self.current().and_then(|p| self.views.get(&p.id))
                else {
                    anyhow::bail!("Go to Line lost the selected file.");
                };
                let path = pane.resource_id.as_deref().context("Missing local file.")?;
                file.read(cx)
                    .line_frame_visible(&self.client, path, field, window, cx)
            }
            FrameOverlay::Find(find) => {
                ensure!(self.frame_unobscured(window, cx), "Find is obscured.");
                find.visible(window)
            }
            FrameOverlay::Palette(palette) => palette.visible(self.overlay.as_ref(), window, cx),
            FrameOverlay::Rename(rename) => {
                rename.visible(self.overlay.as_ref(), self.workspace(), window, cx)
            }
        }
    }

    pub(super) fn overlay_content_ready(
        &self,
        spec: &Frame,
        window: &Window,
        cx: &App,
    ) -> Result<bool> {
        ensure!(
            spec.matches_worktree(&self.client)
                && self.bots.is_some() == spec.bots
                && self.selected_launch().is_none()
                && !self.restoring_selection()
                && self.notice.is_none()
                && self.inspector.is_none()
                && self.panels.drawer.is_none()
                && self.panels.visible(Side::Sidebar, &self.state) == spec.sidebar_visible(),
            "The worktree behind the requested overlay changed."
        );
        Ok(self.focus.is_rendered(window)
            && (self.focus.contains_focused(window, cx) || spec.go_to_line))
    }
}

impl FramePalette {
    fn opened(
        overlay: Option<&Overlay>,
        content: FocusHandle,
        window: &Window,
        cx: &App,
    ) -> Result<Self> {
        let picker = frame_picker(overlay)?.entity_id();
        let input = window
            .focused(cx)
            .filter(|focus| *focus != content)
            .context("The Command Palette did not take focus.")?;
        Ok(Self {
            picker,
            input,
            content,
        })
    }

    fn visible(&self, overlay: Option<&Overlay>, window: &Window, cx: &App) -> Result<bool> {
        let picker = frame_picker(overlay)?;
        ensure!(
            picker.entity_id() == self.picker
                && picker.read(cx).selected_index() == Some(0)
                && self.input.is_focused(window),
            "The Command Palette changed during capture."
        );
        ensure!(
            self.content.is_rendered(window),
            "The content behind the Command Palette is no longer visible."
        );
        Ok(self.input.is_rendered(window))
    }
}

fn frame_picker(overlay: Option<&Overlay>) -> Result<&Entity<Palette>> {
    overlay
        .and_then(Overlay::palette_picker)
        .context("The Command Palette is not open.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::picker::{Choice, Glyph, PaletteScope, Section};
    use gpui::{TestAppContext, div, prelude::*};

    struct Surface {
        content: Option<FocusHandle>,
        overlay: Option<Overlay>,
    }

    impl Render for Surface {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            div()
                .size_full()
                .when_some(self.content.as_ref(), |root, content| {
                    root.child(div().track_focus(content).child("Conversation"))
                })
                .when_some(self.overlay.as_ref(), |root, overlay| {
                    root.child(overlay.render(window, |_, _, _| {}, cx))
                })
        }
    }

    #[test]
    fn the_focused_palette_and_its_background_must_both_be_rendered() {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (view, cx) = app.add_window_view(|window, cx| {
            let content = cx.focus_handle();
            content.focus(window, cx);
            Surface {
                content: Some(content),
                overlay: None,
            }
        });
        let frame = cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            let content = window.focused(cx).unwrap();
            view.update(cx, |surface, cx| {
                let section = Section {
                    title: "Go to Workspace".into(),
                    choices: vec![Choice::new("Garden", Glyph::Unread)],
                };
                let picker =
                    cx.new(|cx| Palette::new(vec![section], PaletteScope::Workspace, window, cx));
                surface.overlay = Some(Overlay::palette(picker, cx));
                cx.notify();
                let overlay = surface.overlay.as_ref();
                let frame = FramePalette::opened(overlay, content, window, cx).unwrap();
                assert!(!frame.visible(overlay, window, cx).unwrap());
                frame
            })
        });
        let visible =
            |window: &Window, cx: &App| frame.visible(view.read(cx).overlay.as_ref(), window, cx);
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            assert!(visible(window, cx).unwrap());
            assert!(frame.visible(None, window, cx).is_err());
            frame.content.focus(window, cx);
            assert!(visible(window, cx).is_err());
            frame.input.focus(window, cx);
            assert!(visible(window, cx).unwrap());
            view.update(cx, |surface, cx| {
                surface.content = None;
                cx.notify();
            });
        });
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            assert!(frame.input.is_focused(window));
            assert!(visible(window, cx).is_err());
        });
    }
}
