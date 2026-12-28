pub(super) mod activity;
mod drag;
mod elapsed;
#[cfg(all(
    debug_assertions,
    feature = "ui-frames",
    any(target_os = "macos", target_os = "linux")
))]
mod frame;
mod git;
mod groups;
mod headings;
mod keyboard;
mod menu;
mod navigation;
pub(super) mod order;
mod pins;
pub(super) use pins::WorkspacePin;
mod reveal;
mod roster;
mod rows;
mod sources;
pub(crate) use navigation::Request;
use navigation::{Action, Location, Row};
mod sections;
mod tabs;
mod tree;
mod workspace;
use super::popup::Menu;

use drag::Target;
pub(super) use git::GitState;
use groups::{Id, Listing};
pub(super) use keyboard::SidebarButton;
pub(super) use sections::SectionState;

use super::{
    Desk,
    commands::Command,
    panels::{Header, Side},
};
use crate::{
    appearance,
    controls::{keyboard_button, tool},
};

use desktop_ui::{Spinner, column, muted, row};
use gpui::{Context, Div, FontWeight, Role, div, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;
use tabs::TabIndex;
pub(super) use tabs::visible_side_tab;

impl Desk {
    pub(super) fn sidebar(
        &self,
        width: f32,
        window: &mut gpui::Window,
        cx: &mut Context<Self>,
    ) -> Div {
        let sidebar = column()
            .flex_none()
            .w(px(width))
            .h_full()
            .bg(appearance::sidebar(cx))
            .children(self.sidebar_header(width, window.scale_factor(), cx));
        if let Some(b) = &self.bots {
            return sidebar.child(b.sidebar.clone()).children(self.footer(cx));
        }
        let menu = Menu::new(cx);
        let worktree = std::env::var("CODEVISOR_DESKTOP_WORKTREE").ok();
        let new_chat_index = usize::from(worktree.is_some());
        let new_chat_selected = self.workspace().is_none() && self.selected_launch().is_none();
        let mut keyboard = self.sections.keyboard.borrow_mut();
        let mut clock = elapsed::Clock::now();
        let mut frame = keyboard.frame(window, new_chat_index);
        let sidebar = sidebar
            .child(
                column()
                    .id("sidebar")
                    .on_key_down(cx.listener(Self::sidebar_key))
                    .track_scroll(&self.sections.scroll)
                    .flex_1()
                    .min_h_0()
                    .w_full()
                    .overflow_y_scroll()
                    .px(px(10.))
                    .pt(px(8.))
                    .when_some(worktree, |d, name| {
                        d.child(
                            desktop_ui::development_worktree(name, IconName::Bug)
                                .map(|d| frame.row(keyboard::Key::Server, false, cx).primary(d, cx))
                                .on_sidebar_action(cx, |this, _, window, cx| {
                                    this.perform(Command::Connect, window, cx)
                                }),
                        )
                    })
                    .child(
                        frame
                            .row(keyboard::Key::NewChat, new_chat_selected, cx)
                            .primary(self.new_chat(new_chat_selected, cx), cx),
                    )
                    .children(self.groups(new_chat_index, &mut frame, &mut clock, cx))
                    .map(|sidebar| self.drop_area(sidebar, cx))
                    .map(|list| menu.attach(list, menu::Subject::Background)),
            )
            .children(self.footer(cx));
        frame.finish(&self.sections.scroll);
        clock.watch(window, cx);
        sidebar
    }

    fn sidebar_header(&self, width: f32, scale: f32, cx: &Context<Self>) -> Option<Div> {
        let header = self.panels.header(Side::Sidebar, &self.state)?;
        let bar = row().flex_none().w_full();
        let picker = self.mode_picker(scale, cx);
        Some(match header {
            Header::DrawerModePicker => bar.justify_center().pt(px(10.)).child(picker),
            Header::Titlebar => bar
                .h(px(appearance::TITLEBAR_HEIGHT))
                .gap(px(6.))
                .when_else(
                    width < 264.,
                    |bar| bar.pl(px(91.)),
                    |bar| bar.pl(px(8.)).pr(px(7.)).child(div().flex_1()),
                )
                .map(desktop_ui::titlebar)
                .child(picker.map(desktop_ui::titlebar_control))
                .child(self.sidebar_toggle(cx)),
        })
    }

    fn mode_picker(&self, scale: f32, cx: &Context<Self>) -> gpui::Stateful<Div> {
        let dimensions = desktop_ui::dimensions(cx);
        let dark = cx.theme().is_dark();
        let dense = cfg!(target_os = "macos") && scale > 1.;
        let muted = desktop_ui::material::label(cx).opacity(if dark { 0.108 } else { 0.08 });
        desktop_ui::material::sliding_selection(row(), appearance::sidebar(cx), cx)
            .id("sidebar-mode")
            .role(Role::Group)
            .aria_label("Sidebar Mode")
            .w(px(dimensions.mode_width - 2.))
            .h(px(dimensions.panel_button - 2.))
            .m(px(1.))
            .p(px(4.))
            .gap(px(6.))
            .children([("Bots", true), ("Code", false)].map(|(label, bots)| {
                let selected = self.bots.is_some() == bots;
                row()
                    .id(label)
                    .role(Role::Button)
                    .aria_label(label)
                    .aria_selected(selected)
                    .map(|button| keyboard_button(button, cx))
                    .flex_1()
                    .h_full()
                    .justify_center()
                    .pl(px(match (bots, dense) {
                        (true, true) => 2.5,
                        (true, false) => 1.5,
                        (false, _) => 0.5,
                    }))
                    .when(!dense, |d| d.pt(px(2.)))
                    .text_color(desktop_ui::material::label(cx))
                    .cursor_pointer()
                    .rounded_full()
                    .when(selected, |d| d.bg(muted).font_weight(FontWeight::MEDIUM))
                    .on_sidebar_action(cx, move |this, _, window, cx| {
                        this.switch_mode(bots, window, cx)
                    })
                    .child(label)
            }))
    }

    fn new_chat(&self, selected: bool, cx: &Context<Self>) -> gpui::Stateful<Div> {
        row()
            .id("new")
            .role(Role::Button)
            .aria_label("New chat")
            .aria_selected(selected)
            .cursor_pointer()
            .w_full()
            .flex_none()
            .h(px(28.))
            .mt(px(1.))
            .px(px(12.))
            .gap(px(10.))
            .pt(px(2.))
            .text_color(desktop_ui::material::label(cx))
            .rounded(px(8.5))
            .when(selected, |d| d.bg(appearance::selected(cx)))
            .on_sidebar_action(cx, |this, _, w, cx| this.perform(Command::NewChat, w, cx))
            .child(
                desktop_ui::system_icon("square.and.pencil", IconName::SquarePen, 14)
                    .points(13)
                    .color(appearance::sidebar_detail(cx, selected)),
            )
            .child(div().font_weight(FontWeight::MEDIUM).child("New chat"))
    }

    pub(super) fn pin(&mut self, id: String, cx: &mut Context<Self>) {
        if !self.state.pinned.remove(&id) {
            self.state.pinned.insert(id);
        }
        self.save_sidebar(cx);
        cx.notify();
    }

    fn listing<'a>(&'a self, cx: &'a gpui::App) -> Listing<'a> {
        self.workspace_listing(Some(self.sections.limit), cx)
    }

    fn section_header(
        &self,
        group: &groups::Group<'_>,
        first: bool,
        keys: &mut keyboard::Controls,
        cx: &Context<Self>,
    ) -> gpui::AnyElement {
        if group.id.nested() {
            return self.group_header(group, keys, cx);
        }
        let key = group.id.key();
        let closed = group.closed;
        let opening_archives = closed && group.id == Id::Archive;
        let (symbol, fallback) = if closed {
            ("chevron.right", IconName::ChevronRight)
        } else {
            ("chevron.down", IconName::ChevronDown)
        };
        let heading = appearance::sidebar_heading(cx);
        let header = row()
            .id(format!("group-{key}"))
            .role(Role::Button)
            .group("sidebar-section")
            .aria_label(group.title.clone())
            .aria_expanded(!closed)
            .map(|header| keys.primary(header, cx))
            .rounded(px(6.))
            .cursor_pointer()
            .w_full()
            .h(px(32.))
            .when(!first, |d| d.mt(px(1.)))
            .pt(px(12.))
            .pb(px(4.))
            .px(px(12.))
            .gap(px(6.))
            .flex_none()
            .text_color(heading)
            .text_size(px(11.))
            .font_weight(FontWeight::SEMIBOLD)
            .on_sidebar_action(cx, move |this, _, _, cx| {
                if opening_archives && this.can_connect_draft() {
                    cx.emit(super::DeskEvent::CheckCloudArchives);
                }
                this.edit_sidebar(cx, |state| {
                    if !state.collapsed.remove(&key) {
                        state.collapsed.insert(key.clone());
                    }
                });
            })
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .child(group.title.clone()),
            )
            .child(
                div()
                    .flex_none()
                    .invisible()
                    .group_hover("sidebar-section", |s| s.visible())
                    .child(
                        desktop_ui::system_icon(symbol, fallback, 16)
                            .points(11)
                            .weight(FontWeight::SEMIBOLD)
                            .color(appearance::sidebar_detail(cx, false)),
                    ),
            );
        let header = if group.id == Id::Archive {
            header
        } else {
            self.draggable(
                header,
                Target::Header(group.id.clone()),
                group.title.clone(),
                cx,
            )
        };
        if let Id::Custom(id) = group.id {
            let menu = Menu::new(cx);
            menu.attach(header, menu::Subject::Section(id))
                .into_any_element()
        } else {
            header.into_any_element()
        }
    }

    fn footer(&self, cx: &Context<Self>) -> Vec<gpui::AnyElement> {
        let mut buttons = Vec::new();
        if let Some(label) = self.updates.label() {
            use gpui_component::Sizable;
            let active = cx.theme().foreground;
            let button = row()
                .id("updates")
                .role(Role::Button)
                .aria_label(format!("{label}. Open Settings, Updates"))
                .map(|button| keyboard_button(button, cx))
                .cursor_pointer()
                .h(px(32.))
                .w_full()
                .text_size(px(12.))
                .text_color(appearance::sidebar_detail(cx, false))
                .hover(move |d| d.text_color(active))
                .focus(move |d| d.text_color(active))
                .px(px(12.))
                .gap(px(6.))
                .border_t_1()
                .border_color(desktop_ui::material::label(cx).opacity(0.098))
                .flex_none()
                .on_sidebar_action(cx, |this, _, w, cx| this.show_updates(w, cx))
                .child(row().size(px(14.)).mt(px(2.)).justify_center().child(
                    if self.updates.installing {
                        Spinner::new().xsmall().into_any_element()
                    } else {
                        desktop_ui::system_icon("arrow.down.circle", IconName::CircleArrowDown, 14)
                            .natural_size()
                            .points(12.)
                            .into_any_element()
                    },
                ))
                .child(label);
            buttons.push(button.into_any_element());
        }
        if !cfg!(target_os = "macos") {
            buttons.push(self.shortcuts(cx).into_any_element());
        }
        buttons
    }

    fn shortcuts(&self, cx: &Context<Self>) -> Div {
        row()
            .h(px(33.))
            .px(px(9.))
            .border_t_1()
            .border_color(cx.theme().border)
            .flex_none()
            .gap_1()
            .child(
                tool("server", "Connect to Server", IconName::Monitor, cx)
                    .map(|button| keyboard_button(button, cx))
                    .on_sidebar_action(cx, |this, _, w, cx| this.perform(Command::Connect, w, cx)),
            )
            .child(
                muted(self.machine.name.clone(), cx)
                    .text_size(px(12.))
                    .flex_1()
                    .min_w_0()
                    .truncate(),
            )
            .child(
                tool("commands", "Command Palette", IconName::Search, cx)
                    .map(|button| keyboard_button(button, cx))
                    .on_sidebar_action(cx, |this, _, w, cx| this.perform(Command::Palette, w, cx)),
            )
            .child(
                tool("preferences", "Settings", IconName::Settings, cx)
                    .map(|button| keyboard_button(button, cx))
                    .on_sidebar_action(cx, |this, _, w, cx| this.perform(Command::Settings, w, cx)),
            )
    }
}
