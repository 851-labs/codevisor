use super::{Automation, Countdown, Inspector, Removal};
use crate::widgets::{button, label};
use chrono::Utc;
use desktop_ui::{column, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    label::Label,
    popover::Popover,
};

impl Inspector {
    pub(in crate::sidebar) fn automations(&mut self, cards: &mut Vec<Div>, cx: &Context<Self>) {
        const TITLE: &str = "Automations";
        if self.automations.events.is_empty() || self.collapsed.contains(TITLE) {
            self.automations.hide();
            if !self.automations.events.is_empty() {
                cards.push(self.card(TITLE, Vec::new(), cx));
            }
            return;
        }
        let now = Utc::now();
        self.automations.schedule_tick(now, cx);
        let rows = self
            .automations
            .events
            .iter()
            .map(|event| self.automation_row(event, event.countdown(now), cx))
            .collect();
        cards.push(self.card(TITLE, rows, cx));
    }

    fn automation_row(
        &self,
        event: &Automation,
        time: Option<Countdown>,
        cx: &Context<Self>,
    ) -> AnyElement {
        let open = self.automations.open.as_ref() == Some(&event.id);
        let id = event.id.clone();
        Popover::new(format!("automation-details-{id}"))
            .anchor(Anchor::RightCenter)
            .arrow(true)
            .trigger_style(StyleRefinement::default().w_full().min_w_0())
            .trigger(self.automation_button(event, time, cx))
            .open(open)
            .w(px(320.))
            .p(px(14.))
            .rounded(px(12.))
            .when(open, |popup| {
                popup.child(self.automation_details(event, time, cx))
            })
            .on_open_change(cx.listener(move |this, shown: &bool, _, cx| {
                this.automations.show(&id, *shown);
                cx.notify();
            }))
            .into_any_element()
    }

    fn automation_button(&self, event: &Automation, time: Option<Countdown>, cx: &App) -> Button {
        let title = time
            .map(Countdown::text)
            .unwrap_or_else(|| event.title().to_owned());
        let accessible = match time {
            Some(time) => format!("{}, {}", event.label(), time.spoken()),
            None => event.label(),
        };
        Button::new(format!("automation-{}", event.id))
            .ghost()
            .small()
            .w_full()
            .px_0()
            .h(px(20.))
            .accessibility_label(accessible)
            .tooltip(event.title().to_owned())
            .child(
                row()
                    .w_full()
                    .min_w_0()
                    .gap(px(8.))
                    .child(
                        row()
                            .flex_none()
                            .w(px(20.))
                            .justify_center()
                            .text_color(cx.theme().muted_foreground)
                            .child(event.artwork(&self.clients.chat, cx)),
                    )
                    .child(label(title).text_size(px(12.))),
            )
    }

    fn automation_details(
        &self,
        event: &Automation,
        time: Option<Countdown>,
        cx: &Context<Self>,
    ) -> Div {
        column()
            .gap(px(14.))
            .text_size(px(13.))
            .w_full()
            .child(self.automation_trigger(event, time, cx))
            .when_some(event.note.as_ref(), |body, note| {
                let instructions = div()
                    .id("instructions-scroll")
                    .w_full()
                    .max_h(px(240.))
                    .overflow_y_scroll()
                    .child(
                        Label::new(note.clone())
                            .id("instructions")
                            .selectable(true)
                            .text_size(px(12.)),
                    );
                body.child(section("Instructions", instructions, cx))
            })
            .child(self.automation_removal(event, cx))
    }

    fn automation_trigger(&self, event: &Automation, time: Option<Countdown>, cx: &App) -> Div {
        let condition = condition(event, time, cx);
        if event.schedule() {
            return section("Schedule", condition, cx);
        }
        let source = row()
            .gap(px(8.))
            .items_start()
            .w_full()
            .child(div().flex_none().child("Event"))
            .child(div().flex_1())
            .child(event.artwork(&self.clients.chat, cx))
            .child(div().min_w_0().child(event.label()));
        let details = column()
            .gap(px(8.))
            .child(source)
            .child(div().h(px(1.)).bg(cx.theme().border))
            .child(column().gap(px(2.)).child("When").child(condition));

        section("Trigger", details, cx)
    }

    fn automation_removal(&self, event: &Automation, cx: &Context<Self>) -> Div {
        let id = event.id.clone();
        let state = self.automations.removal.as_ref();
        if let Some(Removal::Confirm(current)) = state
            && current == &id
        {
            return self.removal_confirmation(id, cx);
        }
        let busy = matches!(state, Some(Removal::Pending(_)));
        let removing = matches!(state, Some(Removal::Pending(current)) if current == &id);
        let failed = matches!(state, Some(Removal::Failed(current)) if current == &id);
        let title = if removing {
            "Removing…"
        } else {
            "Remove Automation…"
        };
        group(cx)
            .child(
                div()
                    .id("remove-automation")
                    .role(Role::Button)
                    .aria_label(title)
                    .w_full()
                    .text_color(cx.theme().danger)
                    .child(title)
                    .when(busy, |action| action.opacity(0.5))
                    .when(!busy, |action| {
                        action
                            .cursor_pointer()
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.automations.removal = Some(Removal::Confirm(id.clone()));
                                cx.notify();
                            }))
                    }),
            )
            .when(failed, |group| {
                group.child(
                    div()
                        .text_size(px(12.))
                        .text_color(cx.theme().danger)
                        .child("Couldn't remove this automation."),
                )
            })
    }

    fn removal_confirmation(&self, id: String, cx: &Context<Self>) -> Div {
        group(cx)
            .child(
                div()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("Remove this automation?"),
            )
            .child(muted("The agent won't be woken by it again.", cx))
            .child(
                row()
                    .justify_end()
                    .gap(px(6.))
                    .child(
                        button("cancel-remove", "Cancel", false, cx).on_click(cx.listener(
                            |this, _, _, cx| {
                                this.automations.removal = None;
                                cx.notify();
                            },
                        )),
                    )
                    .child(
                        button("confirm-remove", "Remove Automation", true, cx)
                            .text_color(cx.theme().danger)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.remove_automation(id.clone(), cx)
                            })),
                    ),
            )
    }
}

fn condition(event: &Automation, time: Option<Countdown>, cx: &App) -> Div {
    row()
        .items_start()
        .w_full()
        .gap(px(8.))
        .child(
            Label::new(event.explained.clone())
                .id("condition")
                .selectable(true)
                .when(!event.schedule(), |line| {
                    line.text_color(cx.theme().muted_foreground)
                })
                .min_w_0()
                .flex_1(),
        )
        .when_some(time, |line, time| {
            line.child(
                muted(time.text(), cx)
                    .flex_none()
                    .id("countdown")
                    .role(Role::Label)
                    .aria_label(time.spoken()),
            )
        })
}

fn section(title: &'static str, content: impl IntoElement, cx: &App) -> Div {
    column()
        .w_full()
        .gap(px(6.))
        .child(
            muted(title, cx)
                .text_size(px(12.))
                .font_weight(FontWeight::SEMIBOLD),
        )
        .child(group(cx).child(content))
}

fn group(cx: &App) -> Div {
    column()
        .w_full()
        .gap(px(6.))
        .rounded(px(9.))
        .p(px(10.))
        .bg(cx.theme().foreground.opacity(0.045))
}
