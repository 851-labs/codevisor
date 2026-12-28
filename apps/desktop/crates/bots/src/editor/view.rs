use super::{Editor, Operation, Target};
use crate::{
    avatar::{avatar, symbol},
    sheet,
};
use desktop_ui::{Spinner, Toggle, column, muted, row};
use gpui::{Context, Div, FontWeight, IntoElement, Render, Role, Window, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    tooltip::Tooltip,
};

impl Render for Editor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut content = column()
            .w_full()
            .flex_shrink_0()
            .gap(px(30.))
            .line_height(px(16.))
            .child(self.identity(cx));
        if let Some(bot) = self.target.edited() {
            content = content.child(self.project_section(bot, cx));
        }
        content = content.child(self.model_section(cx));
        if let Target::Fork(bot) = &self.target {
            content = content.child(self.transfer_agents(&bot.name, cx));
        }
        if let Some(error) = &self.error {
            content = content.child(
                row()
                    .justify_between()
                    .gap(px(8.))
                    .child(sheet::error(error.clone(), cx).flex_1())
                    .when(
                        self.machine.is_none()
                            || self.projects.is_none() && self.target.edited().is_some(),
                        |row| {
                            row.child(
                                Button::new("retry-editor")
                                    .small()
                                    .ghost()
                                    .label("Retry")
                                    .disabled(self.operation.is_some())
                                    .on_click(cx.listener(|editor, _, _, cx| editor.load(cx))),
                            )
                        },
                    ),
            );
        }

        let room = (f32::from(window.viewport_size().height) - 320.).max(160.);
        sheet::body()
            .child(self.header(window, cx))
            .child(
                column()
                    .id("bot-form")
                    .w_full()
                    .max_h(px(room))
                    .overflow_y_scroll()
                    .child(content),
            )
            .child(sheet::buttons(
                if self.sandbox_pending() {
                    "Retry"
                } else {
                    self.target.confirm_title()
                },
                self.can_save(cx),
                self.operation.is_some() && !self.sandbox_pending() && !self.sandbox_starting(),
                cx,
            ))
    }
}

impl Editor {
    fn header(&self, window: &Window, cx: &mut Context<Self>) -> Div {
        let value = self.name.read(cx).value();
        let title = match &self.target {
            Target::Fork(_) => "Fork Bot",
            Target::Edit(_) if !value.trim().is_empty() => value.trim(),
            _ => "New Bot",
        };
        let mut header = column()
            .items_center()
            .gap(px(10.))
            .child(self.avatar(window, cx))
            .child(sheet::title(title.to_owned()).max_w_full().truncate());
        if let Some(bot) = self.target.edited() {
            let count = bot.projects.len()
                + usize::from(matches!(
                    self.operation,
                    Some(Operation::ChangingProject { adding: true, .. })
                ));
            let unit = if count == 1 { "project" } else { "projects" };
            header = header.child(
                muted(format!("{} · {count} {unit}", self.machine_name()), cx)
                    .text_size(px(12.))
                    .max_w_full()
                    .truncate()
                    .mt(px(-6.)),
            );
        }
        header
    }

    fn avatar(&self, window: &Window, cx: &mut Context<Self>) -> impl IntoElement {
        let look = self
            .mascot
            .as_ref()
            .and_then(|mascot| self.art.portrait(mascot, cx));
        if self.setup.is_some() {
            return row()
                .size(px(72.))
                .justify_center()
                .child(Spinner::new().small())
                .into_any_element();
        }
        let fallback = self
            .target
            .edited()
            .and_then(|bot| bot.symbol_name.as_deref());
        let face = avatar(symbol(fallback), look, 72.);
        if self.operation.is_some() || self.mascot.is_none() {
            return face.into_any_element();
        }
        let focused = self.avatar_focus.is_focused(window);
        let face = face.child(
            row()
                .absolute()
                .bottom_0()
                .w_full()
                .h(px(21.6))
                .justify_center()
                .bg(gpui::black().opacity(0.35))
                .text_color(gpui::white())
                .text_size(px(14.4))
                .font_weight(FontWeight::SEMIBOLD)
                .opacity(if focused { 1. } else { 0. })
                .group_hover("bot-avatar", |style| style.opacity(1.))
                .child("edit"),
        );
        div()
            .id("bot-avatar")
            .group("bot-avatar")
            .role(Role::Button)
            .aria_label("Edit Mascot")
            .track_focus(&self.avatar_focus)
            .tab_index(0)
            .rounded_full()
            .m(px(-3.))
            .border(px(3.))
            .border_color(gpui::transparent_black())
            .focus_visible(|s| s.border_color(cx.theme().primary))
            .cursor_pointer()
            .tooltip(|window, cx| Tooltip::new("Edit Mascot").build(window, cx))
            .on_click(cx.listener(|editor, _, window, cx| editor.customize(window, cx)))
            .child(face)
            .into_any_element()
    }

    fn transfer_agents(&self, source: &str, cx: &Context<Self>) -> Div {
        let name = self.name.read(cx).value();
        let target = if name.trim().is_empty() {
            "the new bot"
        } else {
            name.trim()
        };
        let detail = if self.move_agents {
            format!("All agents belonging to {source} will transfer to {target}.")
        } else {
            format!("All agents will stay with {source}.")
        };
        sheet::section("Agents")
            .child(
                sheet::card(cx).child(
                    sheet::field("Transfer All Agents").child(
                        Toggle::new(
                            "transfer-agents",
                            "Transfer All Agents",
                            self.move_agents,
                            cx.listener(|editor, checked, _, cx| {
                                editor.move_agents = *checked;
                                cx.notify();
                            }),
                        )
                        .disabled(self.operation.is_some()),
                    ),
                ),
            )
            .child(
                muted(detail, cx)
                    .text_size(px(12.))
                    .text_color(cx.theme().muted_foreground),
            )
    }
}
