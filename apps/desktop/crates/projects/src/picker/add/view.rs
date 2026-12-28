use desktop_ui::row;
use gpui::{App, Context, FontWeight, Hsla, Render, Window, auto, prelude::*, px, relative, rgb};
use gpui_component::{
    ActiveTheme as _, Disableable as _, Sizable as _,
    button::{Button, ButtonCustomVariant, ButtonVariants as _},
    menu::{DropdownMenu, PopupMenuItem},
};

use super::{AddEvent, AddProject, Page};
use crate::widgets::*;

impl Render for AddProject {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        match &self.page {
            Page::Recent => self.recent(cx).into_any_element(),
            Page::Browse(browser) => browser.clone().into_any_element(),
            Page::Git(sheet) => sheet.clone().into_any_element(),
        }
    }
}

impl AddProject {
    fn recent(&self, cx: &Context<Self>) -> impl IntoElement {
        sheet()
            .h_auto()
            .max_h_full()
            .id("add-project-recent")
            .overflow_y_scroll()
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::on_key))
            .child(self.header(cx))
            .child(self.grid(cx))
            .when_some(self.add_error.as_ref(), |view, message| {
                view.child(error(message, cx).flex_none())
            })
            .child(self.footer(cx))
    }

    fn header(&self, cx: &Context<Self>) -> impl IntoElement {
        let header = row()
            .w_full()
            .flex_none()
            .flex_wrap()
            .gap(px(12.))
            .justify_between()
            .child(
                heading("Add Project")
                    .text_size(px(13.))
                    .font_weight(FontWeight::BOLD)
                    .line_height(px(16.)),
            );
        let Some(name) = self.target.name.as_ref().filter(|_| self.targets.len() > 1) else {
            return header;
        };
        let targets = self.targets.clone();
        let current = self.target.clone();
        let weak = cx.weak_entity();
        header.child(
            button("add-project-machine", "")
                .label(name.clone())
                .accessibility_label(format!("Machine, {name}"))
                .tooltip("The machine the project’s folder is on")
                .max_w(relative(0.58))
                .min_w_0()
                .disabled(!self.ready_for_action())
                .dropdown_caret(true)
                .dropdown_menu(move |mut menu, _, _| {
                    for route in &targets {
                        let Some(name) = &route.name else { continue };
                        let target = route.clone();
                        let weak = weak.clone();
                        menu = menu.item(
                            PopupMenuItem::new(name.clone())
                                .checked(route.same(&current))
                                .on_click(move |_, _, cx| {
                                    let _ =
                                        weak.update(cx, |this, cx| this.select_target(&target, cx));
                                }),
                        );
                    }
                    menu.scrollable(true).max_h(px(300.))
                }),
        )
    }

    fn footer(&self, cx: &Context<Self>) -> impl IntoElement {
        let busy = self.adding.is_some();
        let choose = neutral(
            capsule("choose-folder", "Choose Folder…", 126.),
            !self.can_choose_folder(),
            cx,
        )
        .on_click(cx.listener(|this, _, window, cx| this.choose_folder(window, cx)));
        let clone = neutral(capsule("clone-repo", "Clone Repository…", 141.), busy, cx)
            .on_click(cx.listener(|this, _, window, cx| this.clone_repository(window, cx)));
        let cancel = neutral(capsule("add-cancel", "Cancel", 70.), busy, cx)
            .on_click(cx.listener(|_, _, _, cx| cx.emit(AddEvent::Cancel)));
        let add = capsule("add-folder", "Add", 53.).loading(busy);
        let can_add = !busy && self.catalog.is_some() && self.recent.selected().is_some();
        let add = if can_add {
            add.primary()
        } else {
            neutral(add, true, cx)
        }
        .on_click(cx.listener(|this, _, _, cx| this.add(cx)));

        let group = || row().gap(px(8.)).flex_none().max_w_full().flex_wrap();
        group()
            .w_full()
            .child(group().child(choose).child(clone))
            .child(group().ml(auto()).child(cancel).child(add))
    }
}

fn capsule(id: &'static str, label: &'static str, width: f32) -> Button {
    Button::new(id)
        .large()
        .label(label)
        .rounded_full()
        .w(px(width))
        .max_w_full()
        .h(px(28.))
        .flex_none()
        .p_0()
        .border_0()
        .shadow_none()
        .text_size(px(13.))
        .overflow_hidden()
}

fn neutral(button: Button, disabled: bool, cx: &App) -> Button {
    let fill: Hsla = rgb(match (cx.theme().is_dark(), disabled) {
        (true, false) => 0x303030,
        (true, true) => 0x262626,
        (false, false) => 0xebebeb,
        (false, true) => 0xf5f5f5,
    })
    .into();
    let ink = cx.theme().foreground;
    button
        .custom(
            ButtonCustomVariant::new(cx)
                .foreground(ink)
                .hover(fill.blend(ink.opacity(0.06)))
                .active(fill.blend(ink.opacity(0.12))),
        )
        .disabled(disabled)
        .bg(fill)
}
