mod drag;
mod groups;
mod headings;
mod menu;
mod sections;
mod tabs;
mod tree;
use super::popup::Menu;
use crate::profile::RowDetail;
use drag::Target;
use groups::{Id, Listing};
pub(super) use sections::SectionState;

use super::{Desk, Destination, commands::Command};
use crate::{appearance, controls::tool};
use desktop_core::navigation::Workspace;
use desktop_ui::{column, icon, muted, row};
use gpui::{Context, Div, FontWeight, Role, div, prelude::*, px, rgb};
use gpui_component::{ActiveTheme, menu::ContextMenuExt};
use gpui_kit_assets::IconName;
use tabs::{SidebarTab, TabIndex};

impl Desk {
    pub(super) fn sidebar(&self, width: f32, cx: &Context<Self>) -> Div {
        let menu = Menu::new(cx);
        if let Some(b) = &self.bots {
            return column()
                .w(px(width))
                .h_full()
                .flex_none()
                .bg(appearance::sidebar(cx))
                .child(self.sidebar_header(cx))
                .child(b.sidebar.clone())
                .children(self.footer(cx));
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
                    .children(self.groups(cx))
                    .context_menu(move |m, w, cx| menu.sidebar(m, w, cx)),
            )
            .children(self.footer(cx))
    }

    fn sidebar_header(&self, cx: &Context<Self>) -> Div {
        let muted = cx.theme().foreground.opacity(0.09);
        row()
            .flex_none()
            .w_full()
            .h(px(crate::appearance::TITLEBAR_HEIGHT))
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
                                .when(self.bots.is_some() == bots, |d| {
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
        self.save_sidebar(cx);
        cx.notify();
    }

    fn listing(&self) -> Listing<'_> {
        Listing::new(
            &self.nav,
            &self.state,
            &self.sections.data,
            &self.machine,
            self.sections.limit,
        )
    }

    pub(super) fn sidebar_step(&self, next: bool) -> Option<Option<Destination>> {
        let index = TabIndex::new(&self.nav);
        let mut stops = vec![None];
        let mut selected = self.state.selected.is_none().then_some(0);
        let listing = self.listing();
        for group in &listing.groups {
            for (ws, _) in listing.visible_rows(group, self.state.selected.as_deref()) {
                let tabs = index.tabs(ws, self.state.layouts.get(&ws.id));
                let current = self.state.selected.as_ref() == Some(&ws.id);
                if current {
                    selected = Some(stops.len());
                }
                stops.push(Some(Destination {
                    workspace: ws.id.clone(),
                    pane: tabs.main.map(|p| p.id.clone()).unwrap_or_default(),
                }));
                for tab in tabs
                    .side
                    .into_iter()
                    .filter(|tab| !ws.is_archived && (!group.closed || tab.selected))
                {
                    if current && tab.selected {
                        selected = Some(stops.len());
                    }
                    stops.push(Some(Destination {
                        workspace: ws.id.clone(),
                        pane: tab.pane.id.clone(),
                    }));
                }
            }
        }
        let destination = tabs::step(stops.len(), selected, next)?;
        Some(stops.swap_remove(destination))
    }

    fn section_header(&self, group: &groups::Group<'_>, cx: &Context<Self>) -> gpui::AnyElement {
        if group.id.nested() {
            return self.group_header(group, cx);
        }
        let key = group.id.key();
        let closed = group.closed;
        let header = row()
            .id(format!("group-{key}"))
            .role(Role::Button)
            .aria_label(group.title.clone())
            .cursor_pointer()
            .w_full()
            .h(px(25.))
            .mt(px(8.))
            .px(px(12.))
            .gap(px(6.))
            .flex_none()
            .text_color(cx.theme().muted_foreground.opacity(0.75))
            .text_size(px(11.))
            .font_weight(FontWeight::SEMIBOLD)
            .on_click(cx.listener(move |this, _, _, cx| {
                if !this.state.collapsed.remove(&key) {
                    this.state.collapsed.insert(key.clone());
                }
                this.save(cx);
                cx.notify();
            }))
            .child(div().truncate().child(group.title.clone()))
            .when(closed, |d| d.child(icon(IconName::ChevronRight, 12.)));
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
            header
                .context_menu(move |m, _, cx| menu.section(id, m, cx))
                .into_any_element()
        } else {
            header.into_any_element()
        }
    }

    fn groups(&self, cx: &Context<Self>) -> Vec<gpui::AnyElement> {
        let mut elements = Vec::new();
        let index = TabIndex::new(&self.nav);
        let listing = self.listing();
        for group in &listing.groups {
            let closed = group.closed;
            elements.push(self.section_header(group, cx));
            for (row_index, (workspace, depth)) in listing
                .visible_rows(group, self.state.selected.as_deref())
                .into_iter()
                .enumerate()
            {
                let tabs = index.tabs(workspace, self.state.layouts.get(&workspace.id));
                let focused = self.state.selected.as_ref() == Some(&workspace.id);
                let selected =
                    focused && (workspace.is_archived || !tabs.side.iter().any(|tab| tab.selected));
                let main = tabs.main.map(|p| p.id.clone());
                let indent = depth.min(6) as f32 * 12. + if group.id.nested() { 8. } else { 0. };
                let line = self
                    .workspace_row(workspace, selected, main, &group.id, cx)
                    .when(row_index > 0, |row| row.mt(px(1.)))
                    .ml(px(indent));
                let line = if workspace.is_archived || depth != 0 {
                    line
                } else {
                    self.draggable(
                        line,
                        Target::Workspace(group.id.clone(), workspace.id.clone()),
                        workspace.name.clone(),
                        cx,
                    )
                };
                let ws = workspace.id.clone();
                let menu = Menu::new(cx);
                elements.push(
                    line.context_menu(move |m, w, cx| menu.workspace(&ws, m, w, cx))
                        .into_any_element(),
                );
                for tab in tabs
                    .side
                    .into_iter()
                    .filter(|tab| !workspace.is_archived && (!closed || tab.selected))
                {
                    let line = self
                        .tab_row(&tab, focused, workspace.is_archived, cx)
                        .ml(px(indent + 8.));
                    let line = if !workspace.is_archived
                        && let Some(layout) = self.state.layouts.get(&workspace.id)
                        && let Some(tree) = layout.tabs.iter().find(|t| t.contains(&tab.pane.id))
                    {
                        let tab_id = layout.tab_id(tree).to_string();
                        self.draggable(
                            line,
                            Target::Tab(workspace.id.clone(), tab_id),
                            self.pane_title(tab.pane).to_owned(),
                            cx,
                        )
                    } else {
                        line
                    };
                    if workspace.is_archived {
                        elements.push(line.into_any_element());
                    } else {
                        let menu = Menu::new(cx);
                        let id = tab.pane.id.clone();
                        elements.push(
                            line.context_menu(move |m, _, cx| menu.tab(&id, m, cx))
                                .into_any_element(),
                        );
                    }
                }
            }
            if !closed && group.more {
                elements.push(
                    row()
                        .id("more-archived")
                        .role(Role::Button)
                        .aria_label("Show More")
                        .h(px(28.))
                        .px_3()
                        .flex_none()
                        .cursor_pointer()
                        .child(muted("Show More", cx))
                        .on_click(cx.listener(|desk, _, _, cx| {
                            let visible = desk.listing().groups.last().map_or(0, |g| g.roots.len());
                            desk.sections.limit = visible + groups::PAGE;
                            cx.notify();
                        }))
                        .into_any_element(),
                );
            }
        }
        elements
    }

    fn workspace_row(
        &self,
        workspace: &Workspace,
        selected: bool,
        main: Option<String>,
        group: &Id,
        cx: &Context<Self>,
    ) -> gpui::Stateful<Div> {
        let id = workspace.id.clone();
        let archived = workspace.is_archived;
        let project = self
            .nav
            .project(&workspace.project_id)
            .map_or("", |p| &p.name);
        let state = self.nav.main_session(workspace);
        let subtitle = groups::subtitle(
            &self.state,
            workspace,
            state,
            project,
            matches!(group, Id::Project(_)),
        );
        let pr = workspace
            .git
            .as_ref()
            .and_then(|g| g.pull_request.as_ref())
            .filter(|_| self.state.row_details.contains(&RowDetail::PullRequest));
        let glyph = match state.map(|s| s.sidebar_state.as_str()) {
            Some("waitingForUser") => IconName::CircleQuestionMark,
            Some("errored") => IconName::TriangleAlert,
            Some("unread") => IconName::CircleDot,
            Some("inProgress") => IconName::LoaderCircle,
            _ if archived => IconName::Archive,
            _ => IconName::MessageSquare,
        };
        let active = state.is_some_and(|s| s.sidebar_state != "idle");
        let mark = if let Some(session) = state.filter(|_| !active && !archived) {
            desktop_icons::harness(&session.harness_id, 16.)
        } else {
            icon(glyph, 16.)
        };
        let hover = cx.theme().foreground.opacity(0.06);
        row()
            .id(format!("workspace-{id}"))
            .role(Role::Button)
            .aria_label(workspace.name.clone())
            .px(px(10.))
            .gap(px(7.))
            .flex_none()
            .h(px(if subtitle.is_empty() { 28. } else { 41. }))
            .rounded(px(9.))
            .cursor_pointer()
            .when(selected, |d| d.bg(appearance::selected(cx)))
            .when(!selected, |d| d.hover(move |d| d.bg(hover)))
            .on_click(cx.listener(move |this, _, window, cx| {
                if let Some(main) = &main {
                    this.select_pane(main, window, cx);
                } else {
                    this.pick_workspace(&id, window, cx);
                }
            }))
            .child(
                row()
                    .flex_none()
                    .w(px(18.))
                    .justify_center()
                    .child(mark.text_color(if active {
                        cx.theme().primary
                    } else {
                        cx.theme().muted_foreground
                    })),
            )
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
                    .when(!subtitle.is_empty(), |d| {
                        d.child(
                            muted(subtitle, cx)
                                .text_size(px(11.))
                                .line_height(px(13.))
                                .truncate(),
                        )
                    }),
            )
            .when_some(pr, |d, pr| {
                let url = pr.url.clone();
                d.child(
                    div()
                        .id(format!("pr-{}", workspace.id))
                        .role(Role::Button)
                        .aria_label(format!("Open pull request #{}", pr.number))
                        .text_size(px(11.))
                        .text_color(cx.theme().muted_foreground)
                        .child(format!("#{}", pr.number))
                        .on_click(cx.listener(move |_, _, _, cx| {
                            cx.stop_propagation();
                            if url.starts_with("https://") || url.starts_with("http://") {
                                cx.open_url(&url);
                            }
                        })),
                )
            })
            .when(
                self.state.row_details.contains(&RowDetail::Machine)
                    && !matches!(group, Id::Machine(_)),
                |d| d.child(icon(IconName::HardDrive, 14.).text_color(cx.theme().muted_foreground)),
            )
    }

    fn tab_row(
        &self,
        tab: &SidebarTab<'_>,
        focused: bool,
        archived: bool,
        cx: &Context<Self>,
    ) -> gpui::Stateful<Div> {
        let pane = tab.pane;
        let title = self.pane_title(pane).to_owned();
        let id = pane.id.clone();
        let close_id = id.clone();
        let workspace = pane.workspace_id.clone();
        let preview = self.state.preview(&workspace).is_some_and(|p| p.pane == id);
        let selected = focused && tab.selected;
        let glyph = self.pane_icon(pane, 14., cx);
        let hover = cx.theme().foreground.opacity(0.06);
        row()
            .id(format!("tab-{id}"))
            .role(Role::Button)
            .aria_label(title.clone())
            .group("sidebar-tab")
            .mt(px(1.))
            .pl(px(10.))
            .pr(px(4.))
            .h(px(28.))
            .gap(px(7.))
            .flex_none()
            .cursor_pointer()
            .rounded(px(8.))
            .when(selected, |d| d.bg(appearance::selected(cx)))
            .when(!selected, |d| d.hover(move |d| d.bg(hover)))
            .on_click(cx.listener(move |this, e: &gpui::ClickEvent, window, cx| {
                if e.click_count() == 2 && preview {
                    this.keep_document(&workspace, &id, cx);
                }
                this.select_pane(&id, window, cx);
            }))
            .child(
                row()
                    .flex_none()
                    .w(px(18.))
                    .justify_center()
                    .text_color(cx.theme().muted_foreground)
                    .child(glyph),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .font_weight(FontWeight::MEDIUM)
                    .when(preview, |d| d.italic())
                    .child(title),
            )
            .when(tab.split, |d| {
                d.child(icon(IconName::PanelRight, 12.).text_color(cx.theme().muted_foreground))
            })
            .when(!archived, |d| {
                d.child(
                    div()
                        .opacity(0.)
                        .group_hover("sidebar-tab", |style| style.opacity(1.))
                        .child(
                            tool(
                                format!("close-tab-{close_id}"),
                                "Close tab",
                                IconName::X,
                                cx,
                            )
                            .on_click(cx.listener(
                                move |this, _, window, cx| {
                                    cx.stop_propagation();
                                    this.close_tab(&close_id, window, cx);
                                },
                            )),
                        ),
                )
            })
    }

    fn footer(&self, cx: &Context<Self>) -> Vec<gpui::AnyElement> {
        let mut buttons = Vec::new();
        if let Some(label) = self.updates.label() {
            use gpui_component::{Sizable, spinner::Spinner};
            let active = cx.theme().foreground;
            let button = row()
                .id("updates")
                .role(Role::Button)
                .aria_label(format!("{label}. Open Settings, Updates"))
                .cursor_pointer()
                .h(px(32.))
                .w_full()
                .text_size(px(12.))
                .text_color(cx.theme().muted_foreground)
                .hover(move |d| d.text_color(active))
                .px(px(12.))
                .gap(px(6.))
                .border_t_1()
                .border_color(cx.theme().border)
                .flex_none()
                .on_click(cx.listener(|this, _, w, cx| this.show_updates(w, cx)))
                .child(if self.updates.installing {
                    Spinner::new().xsmall().into_any_element()
                } else {
                    icon(IconName::CircleArrowDown, 13.).into_any_element()
                })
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
