use super::{Desk, commands::Command};
use crate::{appearance, controls::tool};
use desktop_core::navigation::{Pane, Workspace};
use desktop_ui::{column, icon, muted, row};
use gpui::{Context, Div, FontWeight, MouseButton, Role, div, prelude::*, px, rgb};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

impl Desk {
    pub(super) fn sidebar(&self, cx: &Context<Self>) -> Div {
        let width = self.state.sidebar_width;
        if let Some(b) = &self.bots {
            return column()
                .w(px(width))
                .h_full()
                .flex_none()
                .bg(appearance::sidebar(cx))
                .child(self.sidebar_header(cx))
                .child(b.sidebar.clone())
                .child(self.footer(cx));
        }
        column()
            .flex_none()
            .w(px(width))
            .h_full()
            .bg(appearance::sidebar(cx))
            .child(self.sidebar_header(cx))
            .child(
                column()
                    .id("sidebar")
                    .flex_1()
                    .min_h_0()
                    .w_full()
                    .overflow_y_scroll()
                    .px(px(10.))
                    .pt(px(8.))
                    .when_some(
                        std::env::var("CODEVISOR_DESKTOP_WORKTREE").ok(),
                        |d, name| {
                            d.child(
                                row()
                                    .id("dev-instance")
                                    .role(Role::Button)
                                    .aria_label("Switch server")
                                    .w_full()
                                    .h(px(30.))
                                    .flex_none()
                                    .px(px(12.))
                                    .rounded(px(9.))
                                    .cursor_pointer()
                                    .bg(rgb(0xd7b529))
                                    .text_color(rgb(0x101010))
                                    .gap(px(10.))
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.perform(Command::Connect, window, cx)
                                    }))
                                    .child(icon(IconName::Bug, 15.))
                                    .child(div().truncate().child(name)),
                            )
                        },
                    )
                    .child(self.new_chat(cx))
                    .children(self.groups(cx)),
            )
            .child(self.footer(cx))
    }

    fn sidebar_header(&self, cx: &Context<Self>) -> Div {
        let muted = cx.theme().foreground.opacity(0.09);
        row()
            .flex_none()
            .w_full()
            .h(px(52.))
            .gap(px(6.))
            .pl(px(8.))
            .pr(px(7.))
            .window_control_area(gpui::WindowControlArea::Drag)
            .child(div().flex_1())
            .child(
                row()
                    .w(px(114.))
                    .h(px(38.))
                    .rounded_full()
                    .border_1()
                    .border_color(cx.theme().border)
                    .bg(cx.theme().background.opacity(0.44))
                    .p(px(4.))
                    .children([("Bots", true), ("Code", false)].into_iter().map(
                        |(label, bots)| {
                            row()
                                .id(label)
                                .role(Role::Button)
                                .aria_label(label)
                                .flex_1()
                                .h_full()
                                .justify_center()
                                .cursor_pointer()
                                .rounded_full()
                                .when(self.bots_mode == bots, |d| {
                                    d.bg(muted).font_weight(FontWeight::SEMIBOLD)
                                })
                                .on_click(cx.listener(move |this, _, window, cx| {
                                    this.switch_mode(bots, window, cx)
                                }))
                                .child(label)
                        },
                    )),
            )
            .child(self.sidebar_toggle(cx))
    }

    fn new_chat(&self, cx: &Context<Self>) -> impl IntoElement {
        let selected = self.workspace().is_none();
        let hover = cx.theme().foreground.opacity(0.06);
        row()
            .id("new")
            .role(Role::Button)
            .aria_label("New chat")
            .cursor_pointer()
            .w_full()
            .flex_none()
            .h(px(28.))
            .mt(px(1.))
            .px(px(12.))
            .gap(px(10.))
            .rounded(px(8.))
            .when(selected, |d| d.bg(appearance::selected(cx)))
            .when(!selected, |d| d.hover(move |d| d.bg(hover)))
            .on_click(cx.listener(|this, _, w, cx| this.perform(Command::NewChat, w, cx)))
            .child(icon(IconName::SquarePen, 14.).text_color(cx.theme().muted_foreground))
            .child(div().font_weight(FontWeight::MEDIUM).child("New chat"))
    }

    pub(super) fn pin(&mut self, id: String, cx: &mut Context<Self>) {
        if !self.state.pinned.remove(&id) {
            self.state.pinned.insert(id);
        }
        self.save(cx);
        cx.notify();
    }

    fn groups(&self, cx: &Context<Self>) -> Vec<gpui::AnyElement> {
        let mut elements = Vec::new();
        for (name, archived, pinned) in [
            ("Pinned", false, true),
            ("Workspaces", false, false),
            ("Archived", true, false),
        ] {
            let mut rows = self
                .nav
                .workspaces
                .iter()
                .filter(|workspace| {
                    let is_bot = self
                        .nav
                        .project(&workspace.project_id)
                        .is_some_and(|p| p.is_bot);
                    !is_bot
                        && workspace.is_archived == archived
                        && (archived || self.state.pinned.contains(&workspace.id) == pinned)
                })
                .peekable();
            if rows.peek().is_none() {
                continue;
            }
            let closed = self.state.collapsed.contains(name);
            elements.push(
                row()
                    .id(name)
                    .role(Role::Button)
                    .aria_label(name)
                    .cursor_pointer()
                    .w_full()
                    .h(px(25.))
                    .mt(px(8.))
                    .px(px(12.))
                    .flex_none()
                    .text_color(cx.theme().muted_foreground.opacity(0.75))
                    .text_size(px(11.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if !this.state.collapsed.remove(name) {
                            this.state.collapsed.insert(name.into());
                        }
                        this.save(cx);
                        cx.notify();
                    }))
                    .child(name)
                    .when(closed, |d| d.child(icon(IconName::ChevronRight, 12.)))
                    .into_any_element(),
            );
            if closed {
                continue;
            }
            for workspace in rows {
                elements.push(self.workspace_row(workspace, cx).into_any_element());
                if !archived {
                    for pane in self.nav.panes_for(&workspace.id) {
                        if workspace.main_session_id.is_some()
                            && pane.session_id() == workspace.main_session_id.as_deref()
                        {
                            continue;
                        }
                        elements.push(self.tab_row(pane, cx).into_any_element());
                    }
                }
            }
        }
        elements
    }

    fn workspace_row(&self, workspace: &Workspace, cx: &Context<Self>) -> impl IntoElement {
        let id = workspace.id.clone();
        let menu_id = id.clone();
        let archived = workspace.is_archived;
        let main = workspace.main_session_id.clone();
        let selected = self.workspace().is_some_and(|w| w.id == id)
            && self
                .current()
                .is_none_or(|p| p.session_id() == main.as_deref() && p.session_id().is_some());
        let project = self
            .nav
            .project(&workspace.project_id)
            .map_or("", |p| &p.name);
        let state = self.nav.main_session(workspace);
        let glyph = match state.map(|s| s.sidebar_state.as_str()) {
            Some("waitingForUser") => IconName::CircleQuestionMark,
            Some("errored") => IconName::TriangleAlert,
            Some("unread") => IconName::CircleDot,
            Some("inProgress") => IconName::LoaderCircle,
            _ if archived => IconName::Archive,
            _ if state.is_some_and(|s| s.harness_id == "muse-code") => IconName::Infinity,
            _ => IconName::MessageSquare,
        };
        let active = state.is_some_and(|s| s.sidebar_state != "idle");
        let hover = cx.theme().foreground.opacity(0.06);
        row()
            .id(format!("workspace-{id}"))
            .role(Role::Button)
            .aria_label(workspace.name.clone())
            .w_full()
            .px(px(11.))
            .gap(px(8.))
            .flex_none()
            .h(px(41.))
            .rounded(px(9.))
            .cursor_pointer()
            .when(selected, |d| d.bg(appearance::selected(cx)))
            .when(!selected, |d| d.hover(move |d| d.bg(hover)))
            .on_click(cx.listener(move |this, _, window, cx| {
                if archived {
                    this.change_archive(id.clone(), false, window, cx);
                } else if let Some(main) = &main {
                    this.pick_session(main, window, cx);
                } else {
                    this.pick_workspace(&id, window, cx);
                }
            }))
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, _, window, cx| {
                    this.workspace_menu(menu_id.clone(), window, cx)
                }),
            )
            .child(icon(glyph, 16.).text_color(if active {
                cx.theme().primary
            } else {
                cx.theme().muted_foreground
            }))
            .child(
                column()
                    .flex_1()
                    .min_w_0()
                    .gap(px(1.))
                    .child(
                        div()
                            .w_full()
                            .truncate()
                            .line_height(px(16.))
                            .font_weight(FontWeight::MEDIUM)
                            .child(workspace.name.clone()),
                    )
                    .child(
                        muted(format!("{project} · {}", workspace.handle), cx)
                            .text_size(px(11.))
                            .line_height(px(13.))
                            .truncate(),
                    ),
            )
            .child(icon(IconName::HardDrive, 14.).text_color(cx.theme().muted_foreground))
    }

    fn tab_row(&self, pane: &Pane, cx: &Context<Self>) -> impl IntoElement {
        let id = pane.id.clone();
        let selected = self.current().is_some_and(|p| p.id == id);
        let glyph = match pane.pane_type.as_str() {
            "terminal" => IconName::SquareTerminal,
            "browser" => IconName::Globe,
            "review" => IconName::FileDiff,
            "file" => IconName::File,
            "chat" => IconName::MessageSquare,
            "screen-sharing" => IconName::Monitor,
            _ => IconName::PanelTop,
        };
        let hover = cx.theme().foreground.opacity(0.06);
        row()
            .id(format!("tab-{id}"))
            .role(Role::Button)
            .aria_label(pane.display_title().to_owned())
            .ml(px(8.))
            .mt(px(1.))
            .pl(px(12.))
            .pr(px(4.))
            .h(px(28.))
            .gap(px(8.))
            .flex_none()
            .cursor_pointer()
            .rounded(px(8.))
            .when(selected, |d| d.bg(appearance::selected(cx)))
            .when(!selected, |d| d.hover(move |d| d.bg(hover)))
            .on_click(cx.listener(move |this, _, window, cx| this.select_pane(&id, window, cx)))
            .child(icon(glyph, 14.).text_color(cx.theme().muted_foreground))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .child(pane.display_title().to_owned()),
            )
            .when(selected, |d| {
                d.child(
                    tool("close-tab", "Close pane", IconName::X, cx).on_click(cx.listener(
                        |this, _, window, cx| {
                            cx.stop_propagation();
                            this.close(window, cx);
                        },
                    )),
                )
            })
    }

    fn footer(&self, cx: &Context<Self>) -> Div {
        row()
            .h(px(33.))
            .px(px(9.))
            .border_t_1()
            .border_color(cx.theme().border)
            .flex_none()
            .gap_1()
            .child(
                tool("server", "Connect to Server", IconName::Monitor, cx)
                    .on_click(cx.listener(|this, _, w, cx| this.perform(Command::Connect, w, cx))),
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
                    .on_click(cx.listener(|this, _, w, cx| this.perform(Command::Palette, w, cx))),
            )
            .child(
                tool("preferences", "Settings", IconName::Settings, cx)
                    .on_click(cx.listener(|this, _, w, cx| this.perform(Command::Settings, w, cx))),
            )
    }
}
