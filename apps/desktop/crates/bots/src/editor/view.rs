use super::{Editor, Operation, Target};
use crate::sheet;
use desktop_ui::{column, muted, row};
use gpui::{
    Context, Div, FontWeight, IntoElement, Render, Window, div, img, linear_color_stop,
    linear_gradient, prelude::*, px, rgb,
};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    spinner::Spinner,
    switch::Switch,
    tooltip::Tooltip,
};

impl Render for Editor {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut content = sheet::body()
            .child(self.header(cx))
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
                                    .on_click(cx.listener(|editor, _, _, cx| editor.load(cx))),
                            )
                        },
                    ),
            );
        }

        let saving = matches!(self.operation, Some(Operation::Saving));
        content.child(sheet::buttons(
            self.target.confirm_title(),
            self.can_save(cx),
            saving,
            cx,
        ))
    }
}

impl Editor {
    fn header(&self, cx: &mut Context<Self>) -> Div {
        let value = self.name.read(cx).value();
        let title = match &self.target {
            Target::Fork(_) => "Fork Bot",
            Target::Edit(_) if !value.trim().is_empty() => value.trim(),
            _ => "New Bot",
        };
        let mut header = column()
            .items_center()
            .gap(px(10.))
            .child(self.avatar(cx))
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
                    .mt(px(-6.)),
            );
        }
        header
    }

    fn avatar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let look = self
            .mascot
            .as_ref()
            .and_then(|mascot| self.art.portrait(mascot, cx));
        let fill = linear_gradient(
            180.,
            linear_color_stop(rgb(0xf7f7f7), 0.),
            linear_color_stop(rgb(0xe0e0e0), 1.),
        );
        let mut avatar = div()
            .id("bot-avatar")
            .group("bot-avatar")
            .relative()
            .size(px(72.))
            .flex()
            .items_center()
            .justify_center()
            .flex_shrink_0()
            .bg(fill)
            .rounded_full()
            .overflow_hidden()
            .cursor_pointer()
            .tab_index(0)
            .tooltip(|window, cx| Tooltip::new("Edit Mascot").build(window, cx))
            .on_click(cx.listener(|editor, _, window, cx| editor.customize(window, cx)));
        if let Some(look) = look {
            avatar = avatar.child(
                img(look)
                    .absolute()
                    .top(px(-2.88))
                    .left(px(-11.52))
                    .size(px(95.04)),
            );
        } else if self.setup.is_some() {
            avatar = avatar.child(Spinner::new().small());
        }
        avatar.child(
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
                .opacity(0.)
                .group_hover("bot-avatar", |style| style.opacity(1.))
                .child("edit"),
        )
    }

    fn transfer_agents(&self, source: &str, cx: &Context<Self>) -> Div {
        let name = self.name.read(cx).value();
        let target = if name.trim().is_empty() {
            "the new bot"
        } else {
            name.trim()
        };
        let detail = format!("All agents belonging to {source} will be transferred to {target}.");
        sheet::section("Agents")
            .child(
                sheet::card(cx).child(
                    sheet::field("Transfer All Agents").child(
                        Switch::new("transfer-agents")
                            .small()
                            .checked(self.move_agents)
                            .disabled(self.operation.is_some())
                            .on_click(cx.listener(|editor, checked, _, cx| {
                                editor.move_agents = *checked;
                                cx.notify();
                            })),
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
