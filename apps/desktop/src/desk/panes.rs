mod split;
use super::{Desk, Destination};
use crate::{
    launch::{Existing, Launcher},
    layout::Tree,
};
use desktop_browser::{BrowserEvent, BrowserPane};
use desktop_chat::{ChatEvent, ChatPane};
use desktop_core::{navigation::Pane, segment};
use desktop_inspector::FilePane;
use desktop_terminal::{TerminalEvent, TerminalPane};
use desktop_ui::{column, muted, row};
use gpui::{
    App, Context, Entity, Focusable, IntoElement, MouseButton, Window, div, prelude::*, px,
    relative,
};
use gpui_component::ActiveTheme;
use serde_json::json;
pub(super) use split::pane_icon;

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
            Self::Screen(kind, _) => kind == &pane.pane_type,
            Self::File(p, _) => {
                p.resource_id == pane.resource_id
                    && (pane.pane_type == "review" || p.metadata == pane.metadata)
                    && p.pane_type == pane.pane_type
            }
            Self::Browser(p, _) => {
                p.provider_id == pane.provider_id
                    && p.pane_type == pane.pane_type
                    && p.resource_id == pane.resource_id
            }
            Self::Blank(_) => crate::layout::NewTab::matches(pane),
            Self::Chat(id, _) => pane.session_id() == Some(id),
            Self::New(_) => pane.pane_type == "chat" && pane.session_id().is_none(),
            Self::Terminal(key, _) => {
                pane.pane_type == "terminal" && pane.resource_id.as_ref().unwrap_or(&pane.id) == key
            }
        }
    }

    pub(super) fn set_visible(&self, visible: bool, cx: &mut App) {
        match self {
            Self::Terminal(_, term) => term.update(cx, |term, cx| term.set_visible(visible, cx)),
            #[cfg(feature = "screen")]
            Self::Screen(_, view) => view.update(cx, |pane, cx| pane.set_visible(visible, cx)),
            _ => {}
        }
    }

    fn element(&self) -> gpui::AnyElement {
        match self {
            Self::Chat(_, view) => view.clone().into_any_element(),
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
    fn live_title(&mut self, id: &str, title: String, window: &mut Window, cx: &mut Context<Self>) {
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
        if self
            .manual_unread
            .as_ref()
            .is_some_and(|(id, _)| self.current().and_then(Pane::session_id) != Some(id.as_str()))
        {
            self.manual_unread = None;
        }
        self.sync_bot_workspace(window, cx);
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
            .filter_map(|id| self.nav.pane(id))
            .cloned()
            .collect::<Vec<_>>();
        for pane in &visible {
            if !self.views.contains_key(&pane.id)
                && let Some(content) = self.make_pane(pane, window, cx)
            {
                self.views.insert(pane.id.clone(), content);
            }
            if pane.pane_type == "review"
                && let Some(Content::File(_, view)) = self.views.get(&pane.id)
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
            }
        }
        for (id, content) in &self.views {
            content.set_visible(visible.iter().any(|pane| &pane.id == id), cx);
        }
        if let Some(pane) = self.current() {
            window.set_window_title(self.pane_title(pane));
        } else {
            window.set_window_title(if self.bots.is_some() {
                "Bots"
            } else {
                "New chat"
            });
        }
        if focus && !self.modal_open() {
            self.focus_current(window, cx);
        }
        if window.is_window_active() && !self.modal_open() {
            self.read_current();
        }
        cx.notify();
    }

    fn make_pane(
        &mut self,
        pane: &Pane,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Content> {
        if crate::layout::NewTab::matches(pane) {
            return Some(self.blank_view(pane.id.clone(), window, cx));
        }
        let ws = self.nav.workspace(&pane.workspace_id)?;
        let client = self.client.clone();
        let cwd = self.nav.directory(ws, Some(pane)).map(str::to_owned);
        if let Some(session) = pane.session_id() {
            let chat = cx.new(|cx| ChatPane::new(client, session.into(), window, cx));
            let drafts = self.profile.read(cx).drafts.clone();
            let session_key = session.to_owned();
            if let Some(saved) = drafts.chat(&self.machine.id, session) {
                chat.update(cx, |view, cx| view.restore_draft(saved, window, cx));
            }
            cx.subscribe_in(
                &chat,
                window,
                move |this, _, event: &ChatEvent, window, cx| match event {
                    ChatEvent::DraftChanged(saved) => {
                        drafts.save_chat(&this.machine.id, &session_key, saved)
                    }
                    ChatEvent::Changed => this.refresh(),
                    ChatEvent::OpenSession(id) => this.pick_session(id, window, cx),
                    ChatEvent::OpenFile(path) => this.open_file(path.clone(), false, window, cx),
                },
            )
            .detach();
            return Some(Content::Chat(session.into(), chat));
        }
        let plugin = pane.provider_id.starts_with("plugin:")
            || (pane.provider_id == "plugin-app" && pane.pane_type == "app");
        if !plugin && pane.provider_id != "codevisor" {
            return None;
        }
        match pane.pane_type.as_str() {
            kind if plugin || kind == "browser" => {
                let id = pane.id.clone();
                let view = cx.new(|cx| {
                    if !plugin {
                        BrowserPane::new_with_profile(
                            client,
                            id.clone(),
                            pane.url(),
                            self.browser.clone(),
                            window,
                            cx,
                        )
                    } else {
                        BrowserPane::plugin(
                            client,
                            id.clone(),
                            pane.provider_id.clone(),
                            kind.into(),
                            pane.resource_id.clone(),
                            window,
                            cx,
                        )
                    }
                });
                cx.subscribe_in(
                    &view,
                    window,
                    move |this, _, e: &BrowserEvent, w, cx| match e {
                        BrowserEvent::NewTab(url) => {
                            this.create(super::workspace::Tab::browser(Some(url)), None, w, cx)
                        }
                        BrowserEvent::OpenSession(session) => this.pick_session(session, w, cx),
                        BrowserEvent::Title(title) => this.live_title(&id, title.clone(), w, cx),
                        BrowserEvent::Navigate(_) => this.refresh(),
                    },
                )
                .detach();
                Some(Content::Browser(pane.clone(), view))
            }

            "chat" => {
                let existing = Existing {
                    workspace: ws.id.clone(),
                    project: ws.project_id.clone(),
                    pane: pane.id.clone(),
                    worktree: self
                        .nav
                        .main_session(ws)
                        .and_then(|s| s.worktree_name.clone()),
                };
                Some(Content::New(Self::launcher(
                    client,
                    &self.machine.id,
                    &self.profile,
                    &self.state,
                    Some(existing),
                    window,
                    cx,
                )))
            }
            "terminal" => {
                let key = pane.resource_id.clone().unwrap_or_else(|| pane.id.clone());
                let cwd = cwd?;
                let term = cx.new(|cx| TerminalPane::new(client, key.clone(), cwd, window, cx));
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
                cx.subscribe_in(&view, window, move |this, _, event: &ScreenEvent, w, cx| {
                    let Some(pane) = this.nav.panes.iter_mut().find(|pane| pane.id == id) else {
                        return;
                    };
                    match event {
                        ScreenEvent::Close => {
                            if this.current().is_some_and(|pane| pane.id == id) {
                                this.close(w, cx);
                            }
                        }
                        ScreenEvent::Title(title) => this.live_title(&id, title.clone(), w, cx),
                        ScreenEvent::Metadata(data) => {
                            let path = format!(
                                "/v1/workspaces/{}/panes/{}",
                                segment(&pane.workspace_id),
                                segment(&pane.id)
                            );
                            let body = json!({
                                "paneType": pane.pane_type,
                                "providerId": pane.provider_id,
                                "title": pane.title,
                                "metadata": data
                            });
                            let client = this.client.clone();
                            desktop_ui::run(
                                cx,
                                async move { client.put::<Pane>(&path, &body).await },
                                |this, result, cx| {
                                    if let Err(error) = result {
                                        this.notice = Some(error.to_string());
                                        cx.notify();
                                    }
                                },
                            )
                            .detach();
                        }
                    }
                })
                .detach();
                Some(Content::Screen(pane.pane_type.clone(), view))
            }
            "file" | "review" => {
                let diff = pane.pane_type == "review";
                let path = if diff {
                    super::workspace::Tab::review_path(pane.metadata.as_deref())
                } else {
                    pane.resource_id.clone()
                };
                let cwd = cwd?;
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
                });
                cx.subscribe_in(&view, window, |this, _, e, w, cx| {
                    this.inspect_event(e, w, cx)
                })
                .detach();
                Some(Content::File(pane.clone(), view))
            }
            _ => None,
        }
    }

    pub(super) fn focus_current(&self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(pane) = self.current() {
            if let Some(view) = self.views.get(&pane.id) {
                view.focus(window, cx);
            } else {
                self.focus.focus(window, cx);
            }
        } else {
            self.home.update(cx, |view, cx| view.focus(window, cx));
        }
    }

    pub(super) fn read_current(&self) {
        if self.archived() {
            return;
        }
        let Some(session) = self
            .current()
            .and_then(Pane::session_id)
            .and_then(|id| self.nav.session(id))
        else {
            return;
        };
        if self.manual_unread.as_ref().is_some_and(|(id, sequence)| {
            id == &session.id && session.latest_attention_sequence == Some(*sequence)
        }) {
            return;
        }
        self.notifications.clear_notifications(&session.id);
        let Some(attention) = session.attention().filter(|a| a.unread) else {
            return;
        };
        let id = session.id.clone();
        let client = self.client.clone();
        desktop_core::spawn(async move {
            let _ = attention.toggle(&id, &client).await;
        });
    }

    pub(super) fn tree(&self, tree: &Tree, cx: &Context<Self>) -> gpui::AnyElement {
        match tree {
            Tree::Leaf(id) => self.leaf(id, cx),
            Tree::Split {
                direction,
                ratio,
                first,
                second,
            } => {
                let horizontal = direction.horizontal();
                let parent = if horizontal { row() } else { column() };
                let divider = Divider(first.first().into(), second.first().into());
                let spacer = div()
                    .id(format!("divider-{}", divider.1))
                    .flex_none()
                    .bg(cx.theme().border)
                    .when(horizontal, |d| d.w(px(4.)).h_full().cursor_col_resize())
                    .when(!horizontal, |d| d.h(px(4.)).w_full().cursor_row_resize())
                    .on_drag(divider.clone(), |value, _, _, cx| cx.new(|_| value.clone()));
                parent
                    .on_drag_move::<Divider>(cx.listener(
                        move |this, event: &gpui::DragMoveEvent<Divider>, _, cx| {
                            if event.drag(cx) != &divider {
                                return;
                            }
                            let offset = event.event.position - event.bounds.origin;
                            let size = event.bounds.size;
                            let fraction = if horizontal {
                                offset.x / size.width
                            } else {
                                offset.y / size.height
                            };
                            if fraction.is_finite()
                                && let Some(id) = &this.state.selected
                                && let Some(layout) = this.state.layouts.get_mut(id)
                            {
                                let index = layout.active_index();
                                if let Some(tree) = layout.tabs.get_mut(index) {
                                    tree.resize(&divider.0, &divider.1, fraction);
                                    this.save(cx);
                                    cx.notify();
                                }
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
                            .when(horizontal, |d| d.w(relative(*ratio)).h_full())
                            .when(!horizontal, |d| d.h(relative(*ratio)).w_full())
                            .overflow_hidden()
                            .child(self.tree(first, cx)),
                    )
                    .child(spacer)
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .min_h_0()
                            .size_full()
                            .overflow_hidden()
                            .child(self.tree(second, cx)),
                    )
                    .into_any_element()
            }
        }
    }

    fn leaf(&self, id: &str, cx: &Context<Self>) -> gpui::AnyElement {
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
        let split = self
            .layout()
            .is_some_and(|l| matches!(l.active(), Some(Tree::Split { .. })));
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
                        this.go(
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
