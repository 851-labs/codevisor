use super::{Desk, Destination};
use desktop_bots::{BotEditorOptions, BotEvent, BotSidebar, BotsHome};
use gpui::{Context, Entity, Window, prelude::*};
pub(super) struct Bots {
    pub home: Entity<BotsHome>,
    pub sidebar: Entity<BotSidebar>,
    previous: Option<Destination>,
}
impl Desk {
    pub fn connected_client(&self) -> desktop_core::Client {
        self.client.clone()
    }

    pub fn set_bot_options(&mut self, options: BotEditorOptions, cx: &mut Context<Self>) {
        self.bot_options = options;
        self.apply_bot_options(cx);
    }

    pub(super) fn apply_bot_options(&self, cx: &mut Context<Self>) {
        let Some(bots) = &self.bots else { return };
        let mut options = self.bot_options.clone();
        if let Some((harness, model)) = &self.state.preferred_model {
            options = options.with_preferred_model(harness, model);
        }
        bots.home
            .update(cx, |home, _| home.set_editor_options(options.clone()));
        bots.sidebar
            .update(cx, |sidebar, _| sidebar.set_editor_options(options));
    }

    pub(super) fn switch_mode(&mut self, bots: bool, w: &mut Window, cx: &mut Context<Self>) {
        if self.bots.is_some() == bots {
            return;
        }
        let previous = self
            .bots
            .as_ref()
            .and_then(|b| b.previous.clone())
            .filter(|d| self.nav.pane(&d.pane).is_some());
        self.configure_mode(bots, w, cx);
        self.go(previous, w, cx);
    }

    pub(super) fn sync_bot_workspace(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(workspace) = self.workspace()
            && let Some(project) = self.nav.project(&workspace.project_id)
        {
            self.configure_mode(project.is_bot, w, cx);
        }
        if let Some(bots) = &self.bots {
            let id = self.workspace().and_then(|ws| ws.main_session_id.clone());
            bots.sidebar
                .update(cx, |v, cx| v.set_selected_session(id, cx));
        }
    }

    fn configure_mode(&mut self, bots: bool, w: &mut Window, cx: &mut Context<Self>) {
        if self.bots.is_some() == bots {
            return;
        }
        self.state.sidebar = true;
        if bots {
            let home = cx.new(|cx| BotsHome::new(self.client.clone(), w, cx));
            let dir = self.profile.read(cx).dir.clone();
            let sidebar = cx.new(|cx| {
                BotSidebar::new_with_profile(self.client.clone(), &dir, &self.machine.id, w, cx)
            });
            cx.subscribe_in(&home, w, |this, _, event, w, cx| {
                this.bot_event(event, w, cx)
            })
            .detach();
            cx.subscribe_in(&sidebar, w, |this, _, event, w, cx| {
                this.bot_event(event, w, cx)
            })
            .detach();
            self.bots = Some(Bots {
                home,
                sidebar,
                previous: self.destination().filter(|d| {
                    self.nav
                        .workspace(&d.workspace)
                        .and_then(|ws| self.nav.project(&ws.project_id))
                        .is_some_and(|project| !project.is_bot)
                }),
            });
            self.apply_bot_options(cx);
        } else {
            self.bots = None;
        }
    }
    fn bot_event(&mut self, event: &BotEvent, w: &mut Window, cx: &mut Context<Self>) {
        match event {
            BotEvent::OpenSession(id) => self.pick_session(id, w, cx),
            BotEvent::Home => self.go(None, w, cx),
            BotEvent::Changed => {
                self.refresh();
                self.refresh_bots(cx);
            }
        }
    }
    pub(super) fn refresh_bots(&self, cx: &mut Context<Self>) {
        if let Some(b) = &self.bots {
            b.sidebar.update(cx, |v, cx| v.refresh(cx));
            b.home.update(cx, |v, cx| v.refresh(cx));
        }
    }
}
