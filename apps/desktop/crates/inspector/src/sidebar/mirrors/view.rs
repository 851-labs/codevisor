use super::{Inspector, Mirror, MirrorState, Tab};
use crate::widgets::copy;
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
    spinner::Spinner,
};
use gpui_kit_assets::IconName as I;

impl Inspector {
    pub(in crate::sidebar) fn mirrors(&self, cards: &mut Vec<Div>, cx: &Context<Self>) {
        if self.data.mirrors.is_empty() {
            return;
        }
        let rows = self
            .data
            .mirrors
            .iter()
            .enumerate()
            .map(|(ix, mirror)| {
                let valid = mirror.listed(&self.workspace_id, &self.data.mirrors);
                mirror.row(
                    ix,
                    !valid || self.pending.is_some() || self.removing_mirror(),
                    cx,
                )
            })
            .collect();
        cards.push(self.card("Mirrors", rows, cx));
    }
}

impl Mirror {
    fn mark(&self, cx: &App) -> AnyElement {
        let theme = cx.theme();
        let (symbol, color) = match self.state {
            MirrorState::Syncing => {
                return Spinner::new()
                    .xsmall()
                    .color(theme.muted_foreground)
                    .into_any_element();
            }
            MirrorState::Failed => (I::CircleAlert, theme.danger),
            MirrorState::Synced if self.pending_changes => (I::CircleDot, theme.muted_foreground),
            MirrorState::Synced if !self.skipped.is_empty() => (I::TriangleAlert, theme.warning),
            MirrorState::Synced => (I::CircleCheck, theme.success),
            MirrorState::Unknown => (I::CircleQuestionMark, theme.muted_foreground),
        };
        div()
            .text_color(color)
            .child(icon(symbol, 14.))
            .into_any_element()
    }

    fn row(&self, ix: usize, busy: bool, cx: &Context<Inspector>) -> AnyElement {
        let name = &self.machine.name;
        let label = self.status();
        let menu = self.clone();
        let owner = cx.weak_entity();
        Button::new(("mirror", ix))
            .ghost()
            .small()
            .w_full()
            .h(px(38.))
            .px(px(2.))
            .disabled(busy)
            .accessibility_label(format!("{name}, {label}"))
            .tooltip(self.help())
            .child(
                row()
                    .gap(px(7.))
                    .w_full()
                    .min_w_0()
                    .child(icon(I::Monitor, 14.))
                    .child(
                        column()
                            .flex_1()
                            .min_w_0()
                            .child(
                                div()
                                    .w_full()
                                    .truncate()
                                    .line_height(px(16.))
                                    .child(name.clone()),
                            )
                            .child(
                                muted(label, cx)
                                    .text_size(px(11.))
                                    .line_height(px(14.))
                                    .truncate(),
                            ),
                    )
                    .child(self.mark(cx)),
            )
            .dropdown_menu(move |popup, _, _| menu.popup(popup, &owner))
            .into_any_element()
    }

    fn popup(&self, mut menu: PopupMenu, owner: &WeakEntity<Inspector>) -> PopupMenu {
        if let Some(path) = self.copy_path() {
            let path = path.to_owned();
            let weak = owner.clone();
            let captured = self.clone();
            menu =
                menu.item(PopupMenuItem::new("Copy Path").icon(I::Copy).on_click(
                    move |_, _, cx| {
                        let _ = weak.update(cx, |this, cx| {
                            if this.tab == Tab::Info
                                && captured.listed(&this.workspace_id, &this.data.mirrors)
                            {
                                copy(path.clone(), cx);
                            }
                        });
                    },
                ))
                .separator();
        }
        let weak = owner.clone();
        let target = self.clone();
        menu.item(
            PopupMenuItem::new("Remove Files")
                .icon(I::Trash)
                .danger()
                .on_click(move |_, win, cx| {
                    let _ =
                        weak.update(cx, |this, cx| this.confirm_mirror(target.clone(), win, cx));
                }),
        )
    }
}
