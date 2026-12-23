use super::{BotSidebar, roster::Roster};
use crate::avatar::symbol;
use crate::search::{Choice, Kind, Picked, SearchMenu};
use gpui::{Context, KeyDownEvent, Window, prelude::*};
use gpui_component::{
    Sizable,
    button::{Button, ButtonVariants},
    popover::Popover,
};
use gpui_kit_assets::IconName;

/// An entry in the command palette's “Go to Bot” section.
pub struct BotDestination<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub session_id: &'a str,
}

impl BotSidebar {
    /// Includes active bots in collapsed sections, in conversation order.
    pub fn destinations(&self) -> impl Iterator<Item = BotDestination<'_>> {
        self.roster.active().map(|bot| BotDestination {
            id: &bot.id,
            name: &bot.name,
            session_id: &bot.session_id,
        })
    }

    pub fn focus_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.search.is_some() || self.roster.active().next().is_none() {
            return;
        }
        let menu = cx.new(|cx| {
            SearchMenu::new(
                Kind::Bots,
                self.roster.choices(),
                Some(&self.art),
                window,
                cx,
            )
        });
        cx.subscribe(&menu, |sidebar, menu, picked: &Picked, cx| {
            if sidebar.search.as_ref() != Some(&menu) {
                return;
            }
            sidebar.search = None;
            if let Some(id) = &picked.0
                && let Some(c) = sidebar.roster.by_id(id).filter(|c| !c.bot.is_archived)
            {
                sidebar.open(Some(c.bot.session_id.clone()), cx);
            }
            cx.notify();
        })
        .detach();
        self.search = Some(menu);
        cx.notify();
    }

    pub(super) fn search_button(&self, cx: &Context<Self>) -> Popover {
        let trigger = Button::new("go-to-bot")
            .ghost()
            .small()
            .icon(IconName::Search)
            .accessibility_label("Go to Bot")
            .tooltip("Go to Bot");
        SearchMenu::popup("bot-search", trigger, self.search.as_ref(), cx).on_open_change(
            cx.listener(|sidebar, open, window, cx| {
                if *open {
                    sidebar.focus_search(window, cx);
                } else {
                    sidebar.search = None;
                    cx.notify();
                }
            }),
        )
    }

    pub(super) fn key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let modifiers = event.keystroke.modifiers;
        if self.search.is_some()
            || modifiers.control
            || modifiers.platform
            || modifiers.alt
            || modifiers.shift
        {
            return;
        }
        match event.keystroke.key.as_str() {
            "up" => self.step(-1, cx),
            "down" => self.step(1, cx),
            "home" | "end" => {
                let mut visible = self.rows.iter().filter_map(|&row| self.roster.bot(row));
                let target = if event.keystroke.key == "home" {
                    visible.next()
                } else {
                    visible.next_back()
                };
                let session = target
                    .filter(|bot| !self.display.selected(bot))
                    .map(|bot| bot.session_id.clone());
                if let Some(session) = session {
                    self.open(Some(session), cx);
                }
            }
            _ => return,
        }
        window.prevent_default();
        cx.stop_propagation();
    }
}

impl Roster {
    pub(super) fn choices(&self) -> Vec<Choice> {
        self.active()
            .map(|bot| Choice {
                id: bot.id.clone(),
                name: bot.name.clone(),
                icon: symbol(bot.symbol_name.as_deref()),
                mascot: bot.mascot.clone(),
                checked: false,
                enabled: true,
            })
            .collect()
    }
}
