use super::{Desk, Pane};
use crate::{desk::commands::Command, layout::Direction};
use desktop_ui::{icon, row};
use gpui::{
    Anchor, Context, Div, EntityId, FontWeight, Render, Role, Stateful, Window, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName;

pub(in crate::desk) fn pane_icon(pane: &Pane) -> IconName {
    match pane.pane_type.as_str() {
        "terminal" => IconName::SquareTerminal,
        "browser" => IconName::Globe,
        "review" => IconName::FileDiff,
        "file" => IconName::File,
        "chat" => IconName::MessageSquare,
        "screen-sharing" => IconName::Monitor,
        "simulator" => IconName::Smartphone,
        _ => IconName::PanelTop,
    }
}

#[derive(Clone)]
struct SplitDrag {
    owner: EntityId,
    source: String,
    label: String,
}

impl Render for SplitDrag {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .rounded(px(8.))
            .py(px(5.))
            .px(px(10.))
            .bg(cx.theme().background)
            .shadow_md()
            .text_size(px(12.))
            .child(self.label.clone())
    }
}

fn edge(x: f32, y: f32) -> Direction {
    if x.min(1. - x) < y.min(1. - y) {
        if x < 0.5 {
            Direction::Left
        } else {
            Direction::Right
        }
    } else if y < 0.5 {
        Direction::Up
    } else {
        Direction::Down
    }
}

impl Desk {
    pub(super) fn split_header(
        &self,
        pane: &Pane,
        focused: bool,
        cx: &Context<Self>,
    ) -> impl IntoElement {
        let title = self.pane_title(pane).to_owned();
        let name = pane.id.clone();
        let activate = name.clone();
        let weak = cx.weak_entity();
        let menu_owner = weak.clone();
        let drag = SplitDrag {
            owner: cx.entity_id(),
            source: name.clone(),
            label: title.clone(),
        };
        row()
            .w_full()
            .flex_none()
            .h(px(28.))
            .px(px(8.))
            .gap(px(4.))
            .border_b_1()
            .border_color(cx.theme().border)
            .child(
                row()
                    .id(format!("focus-split-{name}"))
                    .role(Role::Button)
                    .aria_label(title.clone())
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .gap(px(7.))
                    .on_drag(drag, |drag, _, _, cx| cx.new(|_| drag.clone()))
                    .on_click(cx.listener(move |this, _, w, cx| {
                        if this.current().is_none_or(|pane| pane.id != activate) {
                            this.select_pane(&activate, w, cx);
                        }
                    }))
                    .child(
                        row()
                            .w(px(18.))
                            .flex_none()
                            .justify_center()
                            .text_color(cx.theme().muted_foreground)
                            .child(icon(pane_icon(pane), 12.)),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_size(px(12.))
                            .font_weight(FontWeight::MEDIUM)
                            .when(!focused, |d| d.text_color(cx.theme().muted_foreground))
                            .child(title),
                    ),
            )
            .child(
                Button::new(format!("pane-actions-{name}"))
                    .ghost()
                    .xsmall()
                    .label("•••")
                    .tooltip("Pane actions")
                    .dropdown_menu_with_anchor(Anchor::TopRight, move |mut menu, _, _| {
                        for (label, command) in [
                            ("Split Right", Command::Split(Direction::Right)),
                            ("Split Left", Command::Split(Direction::Left)),
                            ("Split Down", Command::Split(Direction::Down)),
                            ("Split Up", Command::Split(Direction::Up)),
                            ("Move Split to Tab", Command::DetachSplit),
                            ("Close", Command::Close),
                        ] {
                            let weak = weak.clone();
                            let name = name.clone();
                            if matches!(command, Command::Close | Command::DetachSplit) {
                                menu = menu.separator();
                            }
                            menu =
                                menu.item(PopupMenuItem::new(label).on_click(move |_, w, cx| {
                                    let _ = weak.update(cx, |desk, cx| {
                                        if desk
                                            .layout()
                                            .and_then(|l| l.active())
                                            .is_some_and(|tree| tree.contains(&name))
                                        {
                                            desk.select_pane(&name, w, cx);
                                            desk.perform(command, w, cx);
                                        }
                                    });
                                }));
                        }
                        menu
                    })
                    .on_open_change(move |open, _, cx| {
                        let _ = menu_owner.update(cx, |desk, cx| {
                            desk.pane_menu_open = *open;
                            cx.notify();
                        });
                    }),
            )
    }

    pub(super) fn split_target(
        &self,
        element: Stateful<Div>,
        id: &str,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        let target = id.to_owned();
        let accept = target.clone();
        let owner = cx.entity_id();
        let highlight = self
            .split_drop
            .as_ref()
            .filter(|(leaf, _)| leaf == id && cx.has_active_drag());
        element
            .on_drag_move::<SplitDrag>(cx.listener(
                move |desk, e: &gpui::DragMoveEvent<SplitDrag>, _, cx| {
                    let drag = e.drag(cx);
                    if drag.owner != owner
                        || drag.source == target
                        || !e.bounds.contains(&e.event.position)
                    {
                        return;
                    }
                    let delta = e.event.position - e.bounds.origin;
                    let next = edge(
                        delta.x / e.bounds.size.width,
                        delta.y / e.bounds.size.height,
                    );
                    if desk
                        .split_drop
                        .as_ref()
                        .is_none_or(|(leaf, d)| leaf != &target || *d != next)
                    {
                        desk.split_drop = Some((target.clone(), next));
                        cx.notify();
                    }
                },
            ))
            .when_some(highlight, |d, (_, edge)| {
                let color = cx.theme().ring;
                match edge {
                    Direction::Left => d.border_l_2().border_color(color),
                    Direction::Right => d.border_r_2().border_color(color),
                    Direction::Up => d.border_t_2().border_color(color),
                    Direction::Down => d.border_b_2().border_color(color),
                }
            })
            .on_drop(cx.listener(move |desk, drag: &SplitDrag, window, cx| {
                let Some((target, direction)) = desk.split_drop.take() else {
                    return;
                };
                if owner != drag.owner || target != accept || drag.source == target {
                    return;
                }
                let Some(layout) = desk
                    .state
                    .selected
                    .as_ref()
                    .and_then(|id| desk.state.layouts.get_mut(id))
                else {
                    return;
                };
                if !layout
                    .active()
                    .is_some_and(|tree| tree.contains(&target) && tree.contains(&drag.source))
                {
                    return;
                }
                layout.group(&drag.source, &target, direction);
                desk.show(true, window, cx);
                desk.save(cx);
            }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_drop_chooses_the_nearest_edge_in_normalized_pane_coordinates() {
        assert_eq!(edge(0.1, 0.3), Direction::Left);
        assert_eq!(edge(0.8, 0.5), Direction::Right);
        assert_eq!(edge(0.7, 0.2), Direction::Up);
        assert_eq!(edge(0.85, 0.91), Direction::Down);
    }
}
