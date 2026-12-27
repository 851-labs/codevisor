use super::{Content, Desk, Destination, Frame, FrameFind};
use anyhow::{Context as _, Result, ensure};
use gpui::{Context, Window};

impl Desk {
    pub(super) fn frame_find_ready(
        &self,
        spec: &Frame,
        find: &FrameFind,
        target: &Destination,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        if !self.overlay_content_ready(spec, window, cx)? {
            return Ok(false);
        }
        let pane = self.current().context("Missing selected tab for Find.")?;
        ensure!(
            pane.id == target.pane
                && pane.workspace_id == target.workspace
                && self.nav.pane(&target.pane) == Some(pane)
                && self.client.verified_server_id() == Some(self.machine.id.as_str())
                && self.archived_chat.is_none(),
            "The local tab changed before Find."
        );
        let prepare = find.prepare_input(spec);
        match self.views.get(&target.pane) {
            Some(Content::Chat(session, chat)) if pane.session_id() == Some(session.as_str()) => {
                let id = spec.tab.context("Find needs a local chat.")?;
                chat.update(cx, |chat, cx| {
                    chat.prepare_find_frame(
                        &self.client,
                        id,
                        &find.chat_viewport,
                        window,
                        cx,
                        prepare,
                    )
                })
            }
            Some(Content::File(current, file)) if spec.file.is_some() && current == pane => {
                let path = pane.resource_id.as_deref().context("Missing file path.")?;
                file.update(cx, |file, cx| {
                    file.prepare_find_frame(
                        &self.client,
                        path,
                        &find.file_match,
                        window,
                        cx,
                        prepare,
                    )
                })
            }
            _ => anyhow::bail!("The selected tab cannot be searched."),
        }
    }
}
