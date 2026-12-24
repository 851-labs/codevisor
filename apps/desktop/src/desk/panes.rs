mod split;
use super::{Desk, Destination};
use crate::{
    launch::Launcher,
    layout::{DIVIDER, Tree, floating::Size},
};
use desktop_browser::BrowserPane;
use desktop_chat::ChatPane;
use desktop_core::navigation::Pane;
use desktop_inspector::FilePane;
use desktop_terminal::{TerminalEvent, TerminalPane};
use desktop_ui::{column, muted, row};
use gpui::{
    App, Context, Entity, Focusable, IntoElement, MouseButton, Window, div, prelude::*, px,
    relative,
};
use gpui_component::ActiveTheme;

#[derive(Clone, PartialEq)]
struct Divider(String, String);
impl gpui::Render for Divider {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        gpui::Empty
    }
}

pub(super) enum Content {
    Blank(Entity<super::blank::Blank>),
    Chat(String, Entity<ChatPane>),
    Subagent(
        crate::layout::Subagent,
        desktop_core::ConnectionId,
        Entity<desktop_transcript::TranscriptPane>,
    ),
    File(Pane, Entity<FilePane>),
    Browser(Pane, Entity<BrowserPane>),
    #[cfg(feature = "screen")]
    Screen(String, Entity<desktop_screen::ScreenPane>),
    New(Entity<Launcher>),
    Terminal(String, Entity<TerminalPane>),
}

impl Content {
    pub(super) fn matches(&self, pane: &Pane) -> bool {
        match self {
            #[cfg(feature = "screen")]
            Self::Screen(kind, _) => kind == &pane.pane_type && pane.provider_id == "codevisor",
            Self::File(p, _) => {
                p.workspace_id == pane.workspace_id
                    && p.provider_id == pane.provider_id
                    && p.resource_server_id == pane.resource_server_id
                    && p.resource_kind == pane.resource_kind
                    && p.resource_id == pane.resource_id
                    && p.checkout_id == pane.checkout_id
                    && p.created_at == pane.created_at
                    && (pane.pane_type == "review" || p.metadata == pane.metadata)
                    && p.pane_type == pane.pane_type
            }
            Self::Browser(p, _) => {
                p.workspace_id == pane.workspace_id
                    && p.provider_id == pane.provider_id
                    && p.resource_server_id == pane.resource_server_id
                    && p.resource_kind == pane.resource_kind
                    && (p.provider_id != "plugin-app" || p.metadata == pane.metadata)
                    && p.pane_type == pane.pane_type
                    && p.resource_id == pane.resource_id
            }
            Self::Blank(_) => crate::layout::LocalTab::is_blank(pane),
            Self::Chat(id, _) => pane.session_id() == Some(id),
            Self::Subagent(agent, _, _) => {
                crate::layout::LocalTab::is_subagent(pane)
                    && pane.resource_id.as_deref() == Some(agent.tool_call_id.as_str())
                    && pane.resource_server_id == agent.server
            }
            Self::New(_) => pane.pane_type == "chat" && pane.session_id().is_none(),
            Self::Terminal(key, _) => {
                pane.pane_type == "terminal" && pane.resource_id.as_ref().unwrap_or(&pane.id) == key
            }
        }
    }

    pub(super) fn set_visible(&self, visible: bool, cx: &mut App) {
        match self {
            Self::Chat(_, view) => view.update(cx, |chat, cx| chat.set_visible(visible, cx)),
            Self::Terminal(_, term) => term.update(cx, |term, cx| term.set_visible(visible, cx)),
            #[cfg(feature = "screen")]
            Self::Screen(_, view) => view.update(cx, |pane, cx| pane.set_visible(visible, cx)),
            _ => {}
        }
    }

    fn element(&self) -> gpui::AnyElement {
        match self {
            Self::Chat(_, view) => view.clone().into_any_element(),
            Self::Subagent(_, _, view) => view.clone().into_any_element(),
            #[cfg(feature = "screen")]
            Self::Screen(_, v) => v.clone().into_any_element(),
            Self::File(_, v) => v.clone().into_any_element(),
            Self::Browser(_, v) => v.clone().into_any_element(),
            Self::New(view) => view.clone().into_any_element(),
            Self::Blank(view) => view.clone().into_any_element(),
            Self::Terminal(_, view) => view.clone().into_any_element(),
        }
    }

    fn focus(&self, window: &mut Window, cx: &mut App) {
        match self {
            Self::Chat(_, view) => view.update(cx, |view, cx| view.focus(window, cx)),
            Self::Subagent(..) => {}
            #[cfg(feature = "screen")]
            Self::Screen(_, v) => gpui::Focusable::focus_handle(v.read(cx), cx).focus(window, cx),
            Self::File(_, view) => view.update(cx, |view, cx| view.focus(window, cx)),
            Self::Browser(_, v) => v.update(cx, |v, cx| v.focus(window, cx)),
            Self::Blank(view) => view.update(cx, |view, cx| view.focus(window, cx)),
            Self::New(view) => view.update(cx, |view, cx| view.focus(window, cx)),
            Self::Terminal(_, view) => view.update(cx, |view, cx| view.focus(window, cx)),
        }
    }
}

impl Desk {
    pub(super) fn live_title(
        &mut self,
        id: &str,
        title: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.views.contains_key(id) {
            return;
        }
        if title.trim().is_empty() {
            self.live_titles.remove(id);
        } else {
            self.live_titles.insert(id.to_owned(), title);
        }
        if self.visible
            && let Some(pane) = self.current().filter(|pane| pane.id == id)
        {
            window.set_window_title(self.pane_title(pane));
        }
        cx.notify();
    }

    pub(super) fn show(&mut self, focus: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !self.visible {
            return;
        }
        if focus {
            self.sections.reveal.set(true);
        }
        if self
            .manual_unread
            .as_ref()
            .is_some_and(|(connection, id, _)| {
                self.current().is_none_or(|pane| {
                    pane.session_id() != Some(id.as_str())
                        || self
                            .session_client(pane.resource_server_id.as_deref())
                            .is_none_or(|client| client.connection_id() != *connection)
                })
            })
        {
            self.manual_unread = None;
        }
        self.prune_previews();
        self.sync_bot_workspace(window, cx);
        self.present_bot_page(cx);
        self.close_unavailable_preview(window, cx);
        if !self.restoring_selection() {
            self.visit_selection();
            self.remember_selection(cx);
        }
        self.update_inspector(window, cx);
        if self.archived() {
            self.show_archive(focus, window, cx);
            return;
        }
        self.archived_chat = None;
        let mut leaves = Vec::new();
        if let Some(tree) = self.layout().and_then(|layout| layout.active()) {
            tree.leaves(&mut leaves);
        }
        let visible = leaves
            .iter()
            .filter_map(|id| self.displayed_pane(id))
            .cloned()
            .collect::<Vec<_>>();
        for pane in &visible {
            if !self.views.contains_key(&pane.id)
                && let Some(content) = self.make_pane(pane, window, cx)
            {
                self.views.insert(pane.id.clone(), content);
            }
            if let Some(Content::Chat(session, view)) = self.views.get(&pane.id) {
                let side = self.bot_pages.pane(&pane.id).is_none()
                    && self
                        .nav
                        .workspace(&pane.workspace_id)
                        .and_then(|ws| ws.main_session_id.as_deref())
                        .is_some_and(|main| !main.eq_ignore_ascii_case(session));
                view.update(cx, |chat, cx| chat.set_side_chat(side, cx));
            }
            if pane.pane_type == "review"
                && let Some(Content::File(open, view)) = self.views.get_mut(&pane.id)
            {
                let base = self
                    .nav
                    .workspace(&pane.workspace_id)
                    .and_then(|ws| self.nav.project(&ws.project_id))
                    .and_then(|project| project.worktree_base.as_ref())
                    .map(|base| format!("{}/{}", base.remote, base.branch));
                view.update(cx, |review, cx| {
                    review.set_project_base(base, cx);
                    review.apply_review(pane, cx);
                });
                if open.revision != pane.revision {
                    *open = pane.clone();
                }
            }
        }
        self.sync_child_agents(window, cx);
        self.reveal_task(window, cx);
        self.sync_plugin_apps(&visible, window, cx);
        self.sync_file_recents(cx);
        self.browser_tabs
            .return_visible(&visible, &self.views, window, cx);
        for (id, content) in &self.views {
            content.set_visible(visible.iter().any(|pane| &pane.id == id), cx);
        }
        if let Some(pane) = self.current() {
            window.set_window_title(self.pane_title(pane));
        } else {
            window.set_window_title(if self.bots.is_some() {
                "Bots"
            } else {
                self.launcher_title()
            });
        }
        if focus && !self.modal_open() {
            self.focus_current(window, cx);
        }
        if window.is_window_active() && !self.modal_open() {
            self.read_current(cx);
        }
        cx.notify();
    }

    pub(super) fn make_pane(
        &mut self,
        pane: &Pane,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Content> {
        if crate::layout::LocalTab::is_blank(pane) {
            return Some(self.blank_view(pane.id.clone(), window, cx));
        }
        if crate::layout::LocalTab::is_subagent(pane) {
            return self.subagent_view(pane, window, cx);
        }
        let ws = self.nav.workspace(&pane.workspace_id)?;
        let client = self.client.clone();
        let cwd = self.nav.directory(ws, Some(pane)).map(str::to_owned);
        if self.prepare_side_chat(pane, ws, cx) {
            return self.new_chat_view(pane, ws, cwd, window, cx);
        }
        if let Some(session) = pane.session_id() {
            return self.chat_view(pane, session, window, cx);
        }
        let plugin = pane.provider_id.starts_with("plugin:")
            || (pane.provider_id == "plugin-app" && pane.pane_type == "app");
        if !plugin && pane.provider_id != "codevisor" {
            return None;
        }
        match pane.pane_type.as_str() {
            kind if plugin || kind == "browser" => {
                let view = self.attach_browser(pane, None, window, cx)?;
                Some(Content::Browser(pane.clone(), view))
            }

            "terminal" => {
                let key = super::workspace::terminal_key(pane, self.machine_id())?.to_owned();
                let cwd = cwd?;
                let term = cx.new(|cx| {
                    TerminalPane::new(client, key.clone(), cwd, window, cx)
                        .with_server_platform(&self.machine.platform)
                });
                let id = pane.id.clone();
                let focused = id.clone();
                cx.on_focus(
                    &term.read(cx).focus_handle(cx),
                    window,
                    move |desk, w, cx| {
                        if desk.visible
                            && !desk.modal_open()
                            && desk.current().is_some_and(|p| p.id != focused)
                            && desk
                                .layout()
                                .and_then(|l| l.active())
                                .is_some_and(|t| t.contains(&focused))
                        {
                            desk.select_pane(&focused, w, cx);
                        }
                    },
                )
                .detach();
                cx.subscribe_in(
                    &term,
                    window,
                    move |this, _, event: &TerminalEvent, w, cx| {
                        let title = match event {
                            TerminalEvent::Title(title) => title.clone(),
                            TerminalEvent::Exited(code) => format!("Terminal • exited {code}"),
                        };
                        this.live_title(&id, title, w, cx);
                    },
                )
                .detach();
                Some(Content::Terminal(key, term))
            }
            #[cfg(feature = "screen")]
            "simulator" | "screen-sharing" => {
                use desktop_screen::{ScreenEvent, ScreenPane};
                let id = pane.id.clone();
                let view = cx.new(|cx| {
                    ScreenPane::new(
                        client,
                        id.clone(),
                        pane.pane_type == "simulator",
                        pane.metadata.clone(),
                        window,
                        cx,
                    )
                });
                if pane.pane_type == "simulator" {
                    let mut commands = view.read(cx).simulator_commands();
                    cx.observe(&view, move |this, view, cx| {
                        let current = view.read(cx).simulator_commands();
                        if current != commands {
                            commands = current;
                            if this.visible {
                                cx.notify();
                            }
                        }
                    })
                    .detach();
                }
                cx.subscribe_in(&view, window, move |this, screen, event: &ScreenEvent, w, cx| {
                    if !matches!(this.views.get(&id), Some(Content::Screen(_, active)) if active == screen) {
                        return;
                    }
                    match event {
                        ScreenEvent::Close => {
                            if this.current().is_some_and(|pane| pane.id == id) {
                                this.close(w, cx);
                            }
                        }
                        ScreenEvent::Title(title) => this.live_title(&id, title.clone(), w, cx),
                        ScreenEvent::Metadata(data) => this.write_metadata(&id, data.clone(), cx),
                        ScreenEvent::Setup {command} => this.setup_screen(screen, command.as_deref(), w, cx),
                    }
                }).detach();
                Some(Content::Screen(pane.pane_type.clone(), view))
            }
            "file" | "markdown" | "review" => {
                let diff = pane.pane_type == "review";
                let path = if diff {
                    super::workspace::Tab::review_path(pane.metadata.as_deref())
                } else {
                    pane.resource_id.clone()
                };
                let cwd = cwd?;
                let route = Self::document_handler(&pane.workspace_id, Some(pane.id.clone()), cx);
                let view = cx.new(|cx| {
                    FilePane::new_with_profile(
                        client,
                        cwd,
                        path.unwrap_or_default(),
                        diff,
                        self.files.as_ref(),
                        window,
                        cx,
                    )
                    .on_file_route(route)
                });
                if diff {
                    self.watch_review(pane, &view, window, cx);
                }
                let id = pane.id.clone();
                cx.subscribe_in(
                    &view,
                    window,
                    move |desk, file, deleted: &desktop_inspector::FileDeleted, window, cx| {
                        let Some(Content::File(open, active)) = desk.views.get(&id) else {
                            return;
                        };
                        if active == file && file.read(cx).deleted(&deleted.path, cx) {
                            desk.close_deleted_file(open.clone(), window, cx);
                        }
                    },
                )
                .detach();
                let id = pane.id.clone();
                cx.subscribe_in(&view, window, move |this, source, e, w, cx| {
                    if this.current().is_some_and(|p|p.id==id)
                       && matches!(this.views.get(&id),Some(Content::File(_,active)) if active==source) {
                        this.inspect_event(e, w, cx)
                    }
                })
                .detach();
                cx.observe(&view, |this, _, cx| {
                    this.sync_file_recents(cx);
                    cx.notify();
                })
                .detach();
                Some(Content::File(pane.clone(), view))
            }
            _ => None,
        }
    }

    pub(super) fn focus_current(&self, window: &mut Window, cx: &mut Context<Self>) {
        if self.archived()
            || self
                .current()
                .is_some_and(crate::layout::LocalTab::is_subagent)
        {
            self.focus.focus(window, cx);
        } else if let Some(view) = self.current().and_then(|pane| self.views.get(&pane.id)) {
            view.focus(window, cx);
        } else if self.current().is_none() && self.bots.is_none() {
            self.active_launcher()
                .update(cx, |view, cx| view.focus(window, cx));
        } else {
            self.focus.focus(window, cx);
        }
    }

    pub(super) fn read_current(&self, cx: &App) {
        if self.archived() {
            return;
        }
        let Some((client, session)) = self.current().and_then(|pane| self.chat_owner(pane, cx))
        else {
            return;
        };
        if self
            .manual_unread
            .as_ref()
            .is_some_and(|(connection, id, sequence)| {
                client.connection_id() == *connection
                    && id == &session.id
                    && session.latest_attention_sequence == Some(*sequence)
            })
        {
            return;
        }
        if let Some(owner) = self.machine_for(client.connection_id()) {
            self.notifications
                .clear_notifications(&owner.id, &session.id);
        }
        let Some(attention) = session.attention().filter(|a| a.unread) else {
            return;
        };
        let id = session.id;
        desktop_core::spawn(async move {
            let _ = attention.toggle(&id, &client).await;
        });
    }

    pub(super) fn tree(
        &self,
        tree: &Tree,
        area: Size,
        headers: bool,
        cx: &Context<Self>,
    ) -> gpui::AnyElement {
        match tree {
            Tree::Leaf(id) => self.leaf(id, headers, cx),
            Tree::Split {
                direction,
                ratio,
                first,
                second,
            } => {
                let horizontal = direction.horizontal();
                let (leading, trailing) = tree.split_sizes(area);
                let measured = area.width > 0. && area.height > 0.;
                let parent = if horizontal { row() } else { column() };
                let divider = Divider(first.first().into(), second.first().into());
                let spacer = div()
                    .flex_none()
                    .bg(cx.theme().border)
                    .when(horizontal, |d| d.w(px(DIVIDER)).h_full())
                    .when(!horizontal, |d| d.h(px(DIVIDER)).w_full());
                let handle = div()
                    .id(format!("divider-{}", divider.1))
                    .absolute()
                    .occlude()
                    .when(horizontal, |d| {
                        d.left(px(leading.width - 4.))
                            .top_0()
                            .w(px(DIVIDER + 8.))
                            .h_full()
                            .cursor_col_resize()
                    })
                    .when(!horizontal, |d| {
                        d.top(px(leading.height - 4.))
                            .left_0()
                            .h(px(DIVIDER + 8.))
                            .w_full()
                            .cursor_row_resize()
                    })
                    .on_drag(divider.clone(), |value, _, _, cx| cx.new(|_| value.clone()));
                parent
                    .relative()
                    .on_drag_move::<Divider>(cx.listener(
                        move |this, event: &gpui::DragMoveEvent<Divider>, _, cx| {
                            if event.drag(cx) != &divider {
                                return;
                            }
                            let offset = event.event.position - event.bounds.origin;
                            let size = event.bounds.size;
                            let (offset, length) = if horizontal {
                                (offset.x, size.width)
                            } else {
                                (offset.y, size.height)
                            };
                            if let Some(id) = &this.state.selected
                                && let Some(layout) = this.state.layouts.get_mut(id)
                                && layout.resize_at(
                                    &divider.0,
                                    &divider.1,
                                    offset.into(),
                                    length.into(),
                                )
                            {
                                this.save(cx);
                                cx.notify();
                            }
                        },
                    ))
                    .size_full()
                    .min_w_0()
                    .min_h_0()
                    .overflow_hidden()
                    .child(
                        div()
                            .flex_none()
                            .when(horizontal && measured, |d| d.w(px(leading.width)).h_full())
                            .when(!horizontal && measured, |d| {
                                d.h(px(leading.height)).w_full()
                            })
                            .when(horizontal && !measured, |d| d.w(relative(*ratio)).h_full())
                            .when(!horizontal && !measured, |d| d.h(relative(*ratio)).w_full())
                            .overflow_hidden()
                            .child(self.tree(first, leading, true, cx)),
                    )
                    .child(spacer)
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .min_h_0()
                            .size_full()
                            .overflow_hidden()
                            .child(self.tree(second, trailing, true, cx)),
                    )
                    .when(measured, |parent| parent.child(handle))
                    .into_any_element()
            }
        }
    }

    pub(super) fn leaf(&self, id: &str, split: bool, cx: &Context<Self>) -> gpui::AnyElement {
        let name = id.to_owned();
        let content = self.views.get(id).map(Content::element).unwrap_or_else(|| {
            let kind = self.nav.pane(id).map_or("Workspace", |p| &p.title);
            column()
                .items_center()
                .justify_center()
                .size_full()
                .child(muted(format!("{kind} is unavailable on this machine."), cx))
                .into_any_element()
        });
        let focused = self.current().is_some_and(|p| p.id == id);
        column()
            .id(name.clone())
            .size_full()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .when(split, |d| {
                let d = self.split_target(d, id, cx);
                d.when_some(self.nav.pane(id), |d, pane| {
                    d.child(self.split_header(pane, focused, cx))
                })
            })
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, _, window, cx| {
                    if let Some(pane) = this.nav.pane(&name)
                        && this.current().is_none_or(|p| p.id != name)
                    {
                        this.navigate(
                            Some(Destination {
                                workspace: pane.workspace_id.clone(),
                                pane: name.clone(),
                            }),
                            window,
                            cx,
                        );
                    }
                }),
            )
            .child(
                div()
                    .w_full()
                    .flex_1()
                    .min_h_0()
                    .overflow_hidden()
                    .child(content),
            )
            .into_any_element()
    }
}
