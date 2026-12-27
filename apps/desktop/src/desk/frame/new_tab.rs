use super::{
    Content, Desk, Destination, Frame,
    split::{layout_target, separate_tab, verify_pair},
};
use crate::{
    desk::ServerState,
    layout::{Direction, LocalTab, Tree},
    startup::frame::NewTab,
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::Navigation;
use gpui::{Context, Window};

#[cfg(test)]
mod tests;

struct NewTabLayout {
    source: Destination,
    direction: Option<Direction>,
}

impl Desk {
    pub(super) fn open_new_tab_frame(
        &mut self,
        spec: &Frame,
        placement: NewTab,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        let layout = self.new_tab_layout(spec, placement)?;
        self.sync_layouts();
        let selected = layout.install(&mut self.nav, &mut self.state)?;
        if let Some(source) = layout.visible_source() {
            self.mount_frame_source(source, window, cx)?;
        }
        let blank = self.blank_view(selected.pane.clone(), window, cx);
        let Content::Blank(view) = &blank else {
            anyhow::bail!("The New Tab picker is unavailable.");
        };
        ensure!(
            spec.new_tab_view.set(view.entity_id()).is_ok(),
            "The New Tab picker was already opened."
        );
        self.views.insert(selected.pane, blank);
        if let Some(tab) = spec.inspector_tab() {
            self.state.inspector_tab = tab;
        }
        self.apply_frame_display(spec, window, cx)
    }

    pub(super) fn new_tab_frame_ready(
        &self,
        spec: &Frame,
        placement: NewTab,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let layout = self.new_tab_layout(spec, placement)?;
        let selected = layout.selected(&self.nav, &self.state)?;
        let source = layout.visible_source();
        self.verify_layout_selection(spec, &selected, 1 + usize::from(source.is_some()))?;
        let Some(Content::Blank(view)) = self.views.get(&selected.pane) else {
            anyhow::bail!("The New Tab picker is no longer visible.");
        };
        ensure!(
            spec.new_tab_view.get() == Some(&view.entity_id())
                && !self.opening_tabs.reserved(&selected.pane),
            "The New Tab picker changed during capture."
        );
        let picker_ready = self.frame_pane_focus(spec, window, cx)?;
        let ready = layout.ready(picker_ready, |target| {
            self.split_pane_ready(target, window, cx)
        })?;
        Ok(ready && (!spec.sidebar || !self.sections.awaiting_order()))
    }

    fn new_tab_layout(&self, spec: &Frame, placement: NewTab) -> Result<NewTabLayout> {
        let source = layout_target(&self.nav, &self.machine.id, spec.tab, spec.file)?;
        Ok(NewTabLayout::new(source, placement))
    }

    fn mount_frame_source(
        &mut self,
        source: &Destination,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        let pane = self
            .nav
            .pane(&source.pane)
            .context("Missing source tab.")?
            .clone();
        ensure!(
            pane.workspace_id == source.workspace && !self.unavailable_chat(&pane, cx),
            "The source tab is unavailable in this workspace."
        );
        let content = self
            .make_pane(&pane, window, cx)
            .context("Could not open the source tab.")?;
        match &content {
            Content::Chat(session, chat) => {
                let side = self
                    .workspace()
                    .and_then(|ws| ws.main_session_id.as_deref())
                    .is_some_and(|main| !main.eq_ignore_ascii_case(session));
                chat.update(cx, |chat, cx| chat.set_side_chat(side, cx));
            }
            Content::File(..) => {}
            _ => anyhow::bail!("Expected a local chat or source file."),
        }
        content.set_visible(true, cx);
        self.views.insert(pane.id, content);
        Ok(())
    }
}

impl NewTabLayout {
    fn new(source: Destination, placement: NewTab) -> Self {
        let direction = match placement {
            NewTab::Tab => None,
            NewTab::Right => Some(Direction::Right),
            NewTab::Below => Some(Direction::Down),
        };
        Self { source, direction }
    }

    fn visible_source(&self) -> Option<&Destination> {
        self.direction.map(|_| &self.source)
    }

    fn ready(
        &self,
        picker_ready: bool,
        prepare: impl FnOnce(&Destination) -> Result<bool>,
    ) -> Result<bool> {
        let Some(source) = self.visible_source() else {
            return Ok(picker_ready);
        };
        Ok(prepare(source)? && picker_ready)
    }

    fn install(&self, nav: &mut Navigation, state: &mut ServerState) -> Result<Destination> {
        let layout = state
            .layouts
            .get_mut(&self.source.workspace)
            .context("Missing worktree layout.")?;
        ensure!(
            state.local_tabs.is_empty() && separate_tab(layout, &self.source.pane),
            "New Tab needs an existing tab in a fresh worktree frame."
        );
        let tab = LocalTab::new(&self.source.workspace);
        let split = self.direction.map(|dir| (self.source.pane.as_str(), dir));
        layout
            .add_local(&tab, split, true)
            .map_err(anyhow::Error::msg)?;
        state.local_tabs.push(tab);
        LocalTab::project(&mut state.local_tabs, nav);
        state.selected = Some(self.source.workspace.clone());
        self.selected(nav, state)
    }

    fn selected(&self, nav: &Navigation, state: &ServerState) -> Result<Destination> {
        let [tab] = state.local_tabs.as_slice() else {
            anyhow::bail!("Expected one local New Tab.");
        };
        let layout = state
            .layouts
            .get(&self.source.workspace)
            .context("Missing worktree layout.")?;
        ensure!(
            tab.workspace == self.source.workspace
                && state.selected.as_ref() == Some(&tab.workspace)
                && !tab.is_placeholder()
                && tab.subagent.is_none()
                && nav.pane(&tab.id) == Some(&tab.pane())
                && layout.focus == tab.id,
            "The selected New Tab changed during capture."
        );
        if let Some(direction) = self.direction {
            verify_pair(layout, &self.source.pane, &tab.id, direction)?;
        } else {
            ensure!(
                separate_tab(layout, &self.source.pane)
                    && matches!(layout.active(), Some(Tree::Leaf(id)) if id == &tab.id),
                "Expected a separate New Tab alongside the original tab."
            );
        }
        Ok(Destination {
            workspace: tab.workspace.clone(),
            pane: tab.id.clone(),
        })
    }
}
