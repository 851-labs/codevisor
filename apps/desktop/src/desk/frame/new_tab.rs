use super::{
    Content, Desk, Destination, Frame,
    split::{layout_target, separate_tab, verify_pair},
};
use crate::{
    desk::{ServerState, workspace::Tab},
    layout::{Direction, LocalTab, Tree},
    startup::frame::{NewTab, TabCheckout, TabLayout, TabView},
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::{Navigation, Pane};
use gpui::{App, Context, Window};
use uuid::Uuid;

mod side_chat;
#[cfg(test)]
mod tests;

struct NewTabLayout {
    source: Destination,
    direction: Option<Direction>,
    checkout: Option<TabCheckout>,
}

impl Desk {
    pub(super) fn open_new_tab_frame(
        &mut self,
        spec: &Frame,
        tab: TabLayout,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        let layout = NewTabLayout::resolve(&self.nav, &self.machine.id, spec.tab, spec.file, tab)?;
        self.sync_layouts();
        let selected = layout.install(&mut self.nav, &mut self.state)?;
        if let Some(source) = layout.visible_source() {
            self.mount_frame_source(source, window, cx)?;
        }
        let content = match &layout.checkout {
            Some(checkout) => self.side_chat_view(spec, checkout, window, cx)?,
            None => self.blank_view(selected.pane.clone(), window, cx),
        };
        let view = self.frame_tab_view(&layout, &selected, &content, cx)?;
        ensure!(
            spec.new_tab_view.set(view).is_ok(),
            "The requested tab was already opened."
        );
        self.views.insert(selected.pane, content);
        if let Some(tab) = spec.inspector_tab() {
            self.state.inspector_tab = tab;
        }
        self.apply_frame_display(spec, window, cx)
    }

    pub(super) fn new_tab_frame_ready(
        &self,
        spec: &Frame,
        tab: TabLayout,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let layout = NewTabLayout::resolve(&self.nav, &self.machine.id, spec.tab, spec.file, tab)?;
        let selected = layout.selected(&self.nav, &self.state)?;
        let source = layout.visible_source();
        self.verify_layout_selection(spec, &selected, 1 + usize::from(source.is_some()))?;
        let content = self
            .views
            .get(&selected.pane)
            .context("Missing selected view.")?;
        let view = self.frame_tab_view(&layout, &selected, content, cx)?;
        ensure!(
            spec.new_tab_view.get() == Some(&view),
            "The requested tab changed during capture."
        );
        let focused = self.frame_pane_focus(spec, window, cx)?;
        let ready = layout.ready(focused, |target| self.split_pane_ready(target, window, cx))?;
        Ok(ready && (!spec.sidebar || !self.sections.awaiting_order()))
    }

    fn frame_tab_view(
        &self,
        layout: &NewTabLayout,
        selected: &Destination,
        content: &Content,
        cx: &App,
    ) -> Result<TabView> {
        ensure!(
            !self.opening_tabs.reserved(&selected.pane),
            "The selected tab is being opened."
        );
        match (&layout.checkout, content) {
            (None, Content::Blank(view)) => Ok(TabView::Picker(view.entity_id())),
            (Some(checkout), Content::New(launcher)) => Ok(TabView::SideChat {
                launcher: launcher.entity_id(),
                source: layout.source.pane.clone(),
                pane: selected.pane.clone(),
                reservation: self.side_chat_reservation(selected, launcher, cx)?,
                checkout: checkout.clone(),
            }),
            _ => anyhow::bail!("The requested tab content is unavailable."),
        }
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
    fn resolve(
        nav: &Navigation,
        machine: &str,
        tab: Option<Uuid>,
        file: Option<Uuid>,
        request: TabLayout,
    ) -> Result<Self> {
        let source = layout_target(nav, machine, tab, file)?;
        let (placement, checkout) = match request {
            TabLayout::Picker(placement) => (placement, None),
            TabLayout::SideChat(placement) => {
                let checkout = side_chat::checkout(nav, machine, &source)?;
                (placement, Some(checkout))
            }
        };
        let direction = match placement {
            NewTab::Tab => None,
            NewTab::Right => Some(Direction::Right),
            NewTab::Below => Some(Direction::Down),
        };
        Ok(Self {
            source,
            direction,
            checkout,
        })
    }

    fn visible_source(&self) -> Option<&Destination> {
        self.direction.map(|_| &self.source)
    }

    fn ready(
        &self,
        focused: bool,
        prepare: impl FnOnce(&Destination) -> Result<bool>,
    ) -> Result<bool> {
        let Some(source) = self.visible_source() else {
            return Ok(focused);
        };
        Ok(prepare(source)? && focused)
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
        if self.checkout.is_some() {
            nav.panes.push(self.pane(&tab));
            state.local_tabs.push(tab);
        } else {
            state.local_tabs.push(tab);
            LocalTab::project(&mut state.local_tabs, nav);
        }
        state.selected = Some(self.source.workspace.clone());
        self.selected(nav, state)
    }

    fn pane(&self, tab: &LocalTab) -> Pane {
        let Some(checkout) = &self.checkout else {
            return tab.pane();
        };
        Pane {
            provider_id: "codevisor".into(),
            pane_type: "chat".into(),
            title: Tab::NEW_CHAT_TITLE.into(),
            checkout_id: Some(checkout.id.clone()),
            ..tab.pane()
        }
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
                && super::worktree_pane(nav, Uuid::try_parse(&tab.id)?)? == &self.pane(tab)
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
