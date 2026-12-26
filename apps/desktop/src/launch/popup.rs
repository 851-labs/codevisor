use super::Launcher;
use desktop_ui::row;
use gpui::{Context, Div, FontWeight, Role, Stateful, div, prelude::*, px, relative};
use gpui_component::ActiveTheme;
use std::rc::Rc;

impl Launcher {
    pub(super) fn popup(&self, cx: &mut Context<Self>) -> Div {
        let items = self.choices().suggestions.len();
        let body = if self.loading_commands() {
            let label = if !self.models_ready() || self.selection.pending() {
                "Connecting to harness…"
            } else {
                "Loading skills…"
            };
            div()
                .p(px(8.))
                .text_color(cx.theme().muted_foreground)
                .child(label)
                .into_any_element()
        } else {
            gpui::uniform_list(
                "new-chat-choices",
                items,
                cx.processor(|this, range: std::ops::Range<usize>, _, cx| {
                    range.filter_map(|index| this.choice(index, cx)).collect()
                }),
            )
            .track_scroll(&self.choices().scroll)
            .w_full()
            .h(px((items as f32 * 30.).min(self.popup_height)))
            .into_any_element()
        };
        div()
            .absolute()
            .bottom(relative(1.))
            .left_0()
            .right_0()
            .pb(px(8.))
            .child(
                desktop_chat::composer_surface(cx)
                    .id("new-chat-commands")
                    .aria_label("Commands and skills")
                    .p(px(6.))
                    .shadow_md()
                    .occlude()
                    .child(body),
            )
    }

    fn choice(&self, index: usize, cx: &Context<Self>) -> Option<Stateful<Div>> {
        let (name, description, source) = self.choices().suggestions.row(index)?;
        let active = self.choices().suggestions.selected() == Some(index);
        let version = self.choices().version.clone();
        let theme = cx.theme();
        let hover = theme.foreground.opacity(0.06);
        let secondary = if active {
            theme.primary_foreground.opacity(0.8)
        } else {
            theme.muted_foreground
        };
        Some(
            row()
                .id(("launch-choice", index))
                .role(Role::Button)
                .aria_label(
                    [name, description, source]
                        .into_iter()
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join(", "),
                )
                .aria_selected(active)
                .w_full()
                .h(px(30.))
                .flex_none()
                .px(px(10.))
                .gap(px(10.))
                .cursor_pointer()
                .rounded(px(16.))
                .text_size(px(12.))
                .when(active, |s| {
                    s.bg(theme.primary).text_color(theme.primary_foreground)
                })
                .when(!active, |s| s.hover(move |s| s.bg(hover)))
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .font_weight(FontWeight::MEDIUM)
                        .child(name.to_owned()),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_color(secondary)
                        .child(description.to_owned()),
                )
                .when(!source.is_empty(), |s| {
                    s.child(
                        div()
                            .max_w(relative(0.45))
                            .truncate()
                            .text_color(secondary)
                            .child(source.to_owned()),
                    )
                })
                .on_click(cx.listener(move |this, _, window, cx| {
                    if Rc::ptr_eq(&version, &this.choices().version) {
                        this.choose_command(index, window, cx);
                    }
                })),
        )
    }
}
