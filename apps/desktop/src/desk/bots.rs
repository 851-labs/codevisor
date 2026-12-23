use super::{Desk, Destination};
use desktop_bots::{BotEvent, BotSidebar, BotsHome};
use gpui::{Context, Entity, Window, prelude::*};
pub(super) struct Bots {
    pub home: Entity<BotsHome>,
    pub sidebar: Entity<BotSidebar>,
    previous: Option<Destination>,
}
impl Desk {
    pub(super) fn switch_mode(&mut self, bots: bool, w: &mut Window, cx: &mut Context<Self>) {
        if self.bots_mode == bots {
            return;
        }
        self.bots_mode = bots;
        self.state.sidebar = true;
        if bots {
            let home = cx.new(|cx| BotsHome::new(self.client.clone(), w, cx));
            let sidebar = cx.new(|cx| BotSidebar::new(self.client.clone(), w, cx));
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
                previous: self.destination(),
            });
            self.go(None, w, cx);
        } else {
            let previous = self
                .bots
                .take()
                .and_then(|b| b.previous)
                .filter(|d| self.nav.pane(&d.pane).is_some());
            self.go(previous, w, cx);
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
