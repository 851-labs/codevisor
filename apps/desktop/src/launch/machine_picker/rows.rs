use super::{
    Choice, DIVIDER, GAP, MachinePicker, ROW, Target,
    choices::{Item, Status},
};
use desktop_ui::{Spinner, column, icon, muted, row};
use gpui::{App, Context, Div, ElementId, MouseButton, Role, Stateful, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable,
    menu::{ContextMenuExt, PopupMenuItem},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

pub(super) const MACHINES: &str = "Manage Machines…";
pub(super) const SANDBOXES: &str = "Manage Sandboxes…";

impl MachinePicker {
    pub(super) fn item(&self, index: usize, cx: &Context<Self>) -> Div {
        let Some(item) = self.results.item(index) else {
            return div();
        };
        let active = self.results.active.as_ref().and_then(Target::choice) == Some(&item.choice);
        let option = self.choice_row(item, index, active, cx);
        let container = column()
            .w_full()
            .when(self.results.divider_before(index), |view| {
                view.child(
                    div()
                        .h(px(DIVIDER))
                        .pl(px(31.))
                        .pr(px(11.))
                        .py(px(5.))
                        .child(div().h(px(1.)).bg(cx.theme().border)),
                )
            });
        if !item.enabled() {
            return container.child(
                option
                    .a11y_synthetic_children(|tree| tree.parent_node().set_disabled())
                    .pr(px(11.))
                    .opacity(0.55),
            );
        }
        let title = item.favorite_title();
        let target = Target::Row(item.choice.clone());
        let star = Target::Star(item.choice.clone());
        let weak = cx.weak_entity();
        let option = self
            .interactive(option, target, cx)
            .child(self.star(item, active, cx))
            .context_menu(move |menu, _, _| {
                let weak = weak.clone();
                let star = star.clone();
                menu.item(PopupMenuItem::new(title).on_click(move |_, w, cx| {
                    let _ = weak.update(cx, |this, cx| this.activate(&star, w, cx));
                }))
            });
        container.child(option)
    }

    fn choice_row(&self, item: &Item, index: usize, active: bool, cx: &App) -> Stateful<Div> {
        let checked = self.current == item.choice;
        let help = item.help();
        let tip = format!("{} · {help}", item.name);
        option(active, cx)
            .id(item.row_id())
            .role(Role::ListBoxOption)
            .aria_label(item.name.clone())
            .aria_description(help)
            .aria_selected(checked)
            .aria_value(if item.rank.is_some() { "Favorite" } else { "" })
            .aria_position_in_set(index + 1)
            .aria_size_of_set(self.results.len())
            .tooltip(move |w, cx| Tooltip::new(tip.clone()).build(w, cx))
            .pl(px(11.))
            .pr(px(2.))
            .child(
                div()
                    .w(px(12.))
                    .flex_none()
                    .when(checked, |slot| slot.child(icon(IconName::Check, 12.))),
            )
            .child(item.glyph(cx))
            .child(div().flex_1().min_w_0().truncate().child(item.name.clone()))
            .children(item.badge(cx))
    }

    fn interactive(
        &self,
        view: Stateful<Div>,
        target: Target,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        let active = self.results.active.as_ref() == Some(&target);
        let hover = target.clone();
        view.cursor_pointer()
            .when(active, |view| view.aria_active_descendant())
            .on_hover(
                cx.listener(move |this, inside, w, cx| this.hover(hover.clone(), *inside, w, cx)),
            )
            .on_click(cx.listener(move |this, _, w, cx| this.activate(&target, w, cx)))
    }

    fn star(&self, item: &Item, active: bool, cx: &Context<Self>) -> Stateful<Div> {
        let title = item.favorite_title();
        let image = if item.rank.is_some() {
            IconName::StarOff
        } else {
            IconName::Star
        };
        let target = Target::Star(item.choice.clone());
        let focused = self.results.active.as_ref() == Some(&target);
        let shortcut = if cx.platform_info().is_mac() {
            "⌘⇧F"
        } else {
            "Ctrl+Shift+F"
        };
        row()
            .id("machine-favorite")
            .role(Role::Button)
            .aria_label(title)
            .aria_description(item.name.clone())
            .aria_keyshortcuts(shortcut)
            .tooltip(move |w, cx| Tooltip::new(format!("{title} ({shortcut})")).build(w, cx))
            .size(px(22.))
            .flex_none()
            .justify_center()
            .rounded(px(5.))
            .cursor_pointer()
            .when(!active, |star| star.opacity(0.))
            .when(focused, |star| {
                star.border_1()
                    .border_color(cx.theme().primary)
                    .aria_active_descendant()
            })
            .hover(|style| style.bg(cx.theme().foreground.opacity(0.1)))
            .child(icon(image, 13.))
            .on_mouse_down(MouseButton::Left, |_, w, _| w.prevent_default())
            .on_click(cx.listener(move |this, _, w, cx| {
                cx.stop_propagation();
                this.activate(&target, w, cx);
            }))
    }

    pub(super) fn footer(&self, cx: &Context<Self>) -> Div {
        column()
            .flex_none()
            .border_t_1()
            .border_color(cx.theme().border)
            .pt(px(GAP))
            .children(
                [
                    (
                        Target::ManageMachines,
                        "manage-machines",
                        IconName::Settings,
                        MACHINES,
                        "Open Machine Settings",
                    ),
                    (
                        Target::ManageSandboxes,
                        "manage-sandboxes",
                        IconName::Package,
                        SANDBOXES,
                        "Open Sandbox Settings",
                    ),
                ]
                .into_iter()
                .map(|(target, id, image, title, help)| {
                    let active = self.results.active.as_ref() == Some(&target);
                    let view = option(active, cx)
                        .id(id)
                        .role(Role::Button)
                        .aria_label(title)
                        .aria_description(help)
                        .tooltip(move |w, cx| Tooltip::new(help).build(w, cx))
                        .pl(px(31.))
                        .child(icon(image, 16.).text_color(cx.theme().muted_foreground))
                        .child(title);
                    self.interactive(view, target, cx)
                }),
            )
    }
}

fn option(active: bool, cx: &App) -> Div {
    row()
        .w_full()
        .min_w_0()
        .h(px(ROW))
        .flex_none()
        .gap(px(8.))
        .rounded(px(6.))
        .when(active, |view| view.bg(cx.theme().list_active))
}

impl Item {
    fn row_id(&self) -> ElementId {
        let (kind, id) = match &self.choice {
            Choice::Machine(id) => ("chat-machine", id),
            Choice::Sandbox(id) => ("chat-sandbox", id),
        };
        (ElementId::from(kind), id.clone()).into()
    }

    pub(super) fn favorite_title(&self) -> &'static str {
        if self.rank.is_some() {
            "Remove from Favorites"
        } else {
            "Add to Favorites"
        }
    }

    fn glyph(&self, cx: &App) -> Div {
        let checking =
            matches!(self.status, Status::Checking) && matches!(self.choice, Choice::Machine(_));
        row()
            .size(px(16.))
            .flex_none()
            .justify_center()
            .when(checking, |slot| slot.child(Spinner::new().small()))
            .when(!checking, |slot| {
                slot.child(
                    self.symbol
                        .icon(16.)
                        .text_color(cx.theme().muted_foreground),
                )
            })
    }

    fn badge(&self, cx: &App) -> Option<Div> {
        let label = match self.status {
            Status::Checking if matches!(self.choice, Choice::Sandbox(_)) => {
                return Some(row().flex_none().child(Spinner::new().xsmall()));
            }
            Status::Checking | Status::Ready => return None,
            Status::Connect => "Connect…",
            Status::Offline => "Offline",
            Status::Unavailable(_) => "Unavailable",
            Status::Full(_) => "Full",
        };
        Some(muted(label, cx).text_size(px(12.)).flex_none())
    }
}
