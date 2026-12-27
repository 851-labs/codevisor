use super::{BotEvent, BotSidebar, requests::Refresh};
use desktop_ui::{ActionButton, Activate, Spinner, row};
use gpui::{AnyElement, Context, Div, Stateful, div, prelude::*, px};
use gpui_component::{ActiveTheme, Disableable, Sizable, button::ButtonVariants};
use gpui_kit_assets::IconName;

impl BotSidebar {
    pub(super) fn worktree_button(&self, cx: &Context<Self>) -> Option<Stateful<Div>> {
        if !self.display.window_selection {
            return None;
        }
        let name = std::env::var("CODEVISOR_DESKTOP_WORKTREE").ok()?;
        Some(
            desktop_ui::development_worktree(name, IconName::Bug)
                .tab_index(0)
                .focus_visible(|s| s.border_2().border_color(cx.theme().ring))
                .on_activate(Self::listener(cx, |_, _, cx| {
                    cx.emit(BotEvent::SwitchServer)
                })),
        )
    }

    pub fn has_conversations(&self) -> bool {
        !self.rows.is_empty()
    }

    fn busy(&self) -> bool {
        self.writing.is_some()
            || self.opening.is_some()
            || self.servers.iter().any(|s| {
                s.loading
                    .as_ref()
                    .is_some_and(|load| load.refresh == Refresh::Roster)
            })
    }

    pub fn toolbar_search(&self, cx: &Context<Self>) -> Option<AnyElement> {
        if self.rows.is_empty() {
            return None;
        }
        let busy = self.busy();
        let search = self.roster.active().next().is_some();
        if !busy && !search {
            return None;
        }
        Some(
            row()
                .flex_none()
                .gap(px(6.))
                .when(busy, |d| d.child(Spinner::new().small()))
                .when(search, |d| {
                    d.child(
                        div()
                            .id("bot-search-control")
                            .map(desktop_ui::titlebar_control)
                            .child(self.search_button(cx)),
                    )
                })
                .into_any_element(),
        )
    }

    pub(super) fn standalone_controls(&self, cx: &Context<Self>) -> Div {
        row()
            .justify_end()
            .gap(px(6.))
            .px(px(10.))
            .h(px(32.))
            .flex_shrink_0()
            .when(self.busy(), |d| d.child(Spinner::new().small()))
            .when(self.roster.active().next().is_some(), |d| {
                d.child(self.search_button(cx))
            })
            .child(
                ActionButton::new("compose-bot", Self::listener(cx, Self::new_bot))
                    .disabled(!self.can_create_bot())
                    .ghost()
                    .icon(IconName::MessageSquarePlus)
                    .tooltip("New Bot")
                    .accessibility_label("New Bot"),
            )
    }
}
