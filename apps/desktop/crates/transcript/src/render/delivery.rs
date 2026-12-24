use crate::{BotAction, BotDelivery, TranscriptPane, rows::Row};
use desktop_ui::{icon, row};
use gpui::{
    Anchor, Animation, AnimationExt, AnyElement, App, Context, FontWeight, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName;
use std::time::Duration;

impl TranscriptPane {
    pub(super) fn delivery(&self, message: &Row, cx: &Context<Self>) -> Option<AnyElement> {
        if !self.interactive() {
            return None;
        }
        let state = message.turn.bubble.as_ref()?.delivery.as_ref()?;
        let id = message.turn.item.message_id.clone()?;
        let (label, symbol, color, reason, action) = match state {
            BotDelivery::WaitingForUpdate => {
                return Some(
                    Button::new("bot-cancel-waiting")
                        .ghost()
                        .xsmall()
                        .label("Cancel Send")
                        .on_click(cx.listener(move |pane, _, _, cx| {
                            if pane.interactive()
                                && pane.current_delivery(&id)
                                    == Some(&BotDelivery::WaitingForUpdate)
                            {
                                cx.emit(BotAction::CancelWaiting(id.clone()));
                            }
                        }))
                        .into_any_element(),
                );
            }
            BotDelivery::Sending => return Some(progress(cx)),
            BotDelivery::Failed(reason) => (
                "Not Delivered",
                IconName::CircleAlert,
                cx.theme().danger,
                Some(reason.clone()),
                (
                    "Try Again",
                    IconName::RefreshCw,
                    BotAction::Retry(id.clone()),
                ),
            ),
            BotDelivery::AwaitingStep => (
                "Waiting on tool",
                IconName::Hourglass,
                cx.theme().muted_foreground,
                None,
                (
                    "Send Now",
                    IconName::CornerRightUp,
                    BotAction::SendNow(id.clone()),
                ),
            ),
        };
        let owner = cx.weak_entity();
        let original = state.clone();
        let menu = Button::new("bot-delivery")
            .ghost()
            .xsmall()
            .compact()
            .dropdown_caret(false)
            .accessibility_label(label)
            .when_some(
                reason.filter(|reason| !reason.is_empty()),
                |button, reason| button.tooltip(reason),
            )
            .child(
                row()
                    .gap(px(4.))
                    .text_color(color)
                    .text_size(px(11.))
                    .font_weight(FontWeight::MEDIUM)
                    .child(icon(symbol, 12.))
                    .child(label),
            )
            .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, _| {
                let item = |title: &'static str, icon: IconName, event: BotAction| {
                    let owner = owner.clone();
                    let id = id.clone();
                    let original = original.clone();
                    PopupMenuItem::new(title)
                        .icon(icon)
                        .on_click(move |_, _, cx| {
                            let _ = owner.update(cx, |pane, cx| {
                                if pane.interactive()
                                    && pane.current_delivery(&id) == Some(&original)
                                {
                                    cx.emit(event.clone());
                                }
                            });
                        })
                };
                menu.item(item(action.0, action.1, action.2.clone()))
                    .item(item("Delete", IconName::Trash, BotAction::Discard(id.clone())).danger())
            });
        Some(menu.into_any_element())
    }

    fn current_delivery(&self, id: &str) -> Option<&BotDelivery> {
        self.rows
            .iter()
            .rev()
            .filter_map(|line| line.message())
            .find_map(|row| {
                let turn = &row.turn;
                if turn.item.message_id.as_deref() == Some(id) {
                    return turn.bubble.as_ref()?.delivery.as_ref();
                }
                None
            })
    }
}

fn progress(cx: &App) -> AnyElement {
    let color = cx.theme().muted_foreground;
    let track = div()
        .id("bot-send-progress")
        .aria_label("Sending")
        .rounded_full()
        .w(px(48.))
        .h(px(4.))
        .bg(color.opacity(0.25));
    let fill = div().rounded_full().bg(color).h_full();
    if cx.reduce_motion() {
        return track.child(fill.w(px(24.))).into_any_element();
    }
    let animation = Animation::new(Duration::from_secs(12)).with_max_fps(10.);
    track
        .child(fill.with_animation("sending", animation, |fill, t| {
            let share = 0.12 + 0.78 * (1. - (1. - t).powi(2));
            fill.w(px(48. * share))
        }))
        .into_any_element()
}
