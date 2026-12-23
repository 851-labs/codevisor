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
use gpui::{App, Context, Entity, IntoElement, MouseButton, Window, div, prelude::*, px, relative};
use gpui_component::ActiveTheme;
use serde_json::json;

#[derive(Clone, PartialEq)]
struct Divider(String, String);
impl gpui::Render for Divider {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        gpui::Empty
    }
}

pub(super) enum Content {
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
                    && p.metadata == pane.metadata
                    && p.pane_type == pane.pane_type
            }
            Self::Browser(p, _) => {
                p.provider_id == pane.provider_id
                    && p.pane_type == pane.pane_type
                    && p.resource_id == pane.resource_id
            }
            Self::Chat(id, _) => pane.session_id() == Some(id),
            Self::New(_) => pane.pane_type == "chat" && pane.session_id().is_none(),
            Self::Terminal(key, _) => {
                pane.pane_type == "terminal" && pane.resource_id.as_ref().unwrap_or(&pane.id) == key
            }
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
            Self::Terminal(_, view) => view.clone().into_any_element(),
        }
    }

    fn focus(&self, window: &mut Window, cx: &mut App) {
        match self {
            Self::Chat(_, view) => view.update(cx, |view, cx| view.focus(window, cx)),
            #[cfg(feature = "screen")]
            Self::Screen(_, v) => gpui::Focusable::focus_handle(v.read(cx), cx).focus(window, cx),
            Self::File(_, _) => {}
            Self::Browser(_, v) => v.update(cx, |v, cx| v.focus(window, cx)),
            Self::New(view) => view.update(cx, |view, cx| view.focus(window, cx)),
            Self::Terminal(_, view) => view.update(cx, |view, cx| view.focus(window, cx)),
        }
    }
}

impl Desk {
    pub(super) fn show(&mut self, focus: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !self.visible {
            return;
        }
        self.update_inspector(window, cx);
        if let Some(b) = &self.bots {
            let id = self.current().and_then(Pane::session_id).map(str::to_owned);
            b.sidebar.update(cx, |v, cx| v.set_selected_session(id, cx));
        }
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
        }
        for (id, content) in &self.views {
            if let Content::Terminal(_, term) = content {
                let active = visible.iter().any(|pane| &pane.id == id);
                term.update(cx, |term, cx| term.set_visible(active, cx));
            }
        }
        if let Some(pane) = self.current() {
            window.set_window_title(pane.display_title());
        } else {
            window.set_window_title("New chat");
        }
        if focus && self.overlay.is_none() {
            self.focus_current(window, cx);
        }
        if window.is_window_active() && self.overlay.is_none() {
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
        let ws = self.nav.workspace(&pane.workspace_id)?;
        let client = self.client.clone();
        let cwd = self.nav.directory(ws, Some(pane)).map(str::to_owned);
        if let Some(session) = pane.session_id() {
            let chat = cx.new(|cx| ChatPane::new(client, session.into(), window, cx));
            cx.subscribe_in(
                &chat,
                window,
                |this, _, event: &ChatEvent, window, cx| match event {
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
                        BrowserPane::new(client, id.clone(), pane.url(), window, cx)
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
                        BrowserEvent::Title(title) => {
                            if let Some(p) = this.nav.panes.iter_mut().find(|p| p.id == id) {
                                p.live_title = Some(title.clone());
                                cx.notify();
                            }
                        }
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
                cx.subscribe(&term, move |this, _, event: &TerminalEvent, cx| {
                    if let Some(pane) = this.nav.panes.iter_mut().find(|pane| pane.id == id) {
                        pane.live_title = Some(match event {
                            TerminalEvent::Title(title) => title.clone(),
                            TerminalEvent::Exited(code) => format!("Terminal • exited {code}"),
                        });
                        cx.notify();
                    }
                })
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
                        ScreenEvent::Title(title) => {
                            pane.live_title = Some(title.clone());
                            cx.notify();
                        }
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
                    pane.metadata
                        .as_ref()
                        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
                        .and_then(|v| v["path"].as_str().map(str::to_owned))
                } else {
                    pane.resource_id.clone()
                };
                let cwd = cwd?;
                let view = cx.new(|cx| {
                    FilePane::new(client, cwd, path.unwrap_or_default(), diff, window, cx)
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
        let Some(session) = self
            .current()
            .and_then(Pane::session_id)
            .and_then(|id| self.nav.session(id))
        else {
            return;
        };
        self.notifications.clear_notifications(&session.id);
        if session.unread_count == 0 && session.sidebar_state != "unread" {
            return;
        }
        let Some(sequence) = session.latest_attention_sequence else {
            return;
        };
        let path = format!("/v1/sessions/{}/read", segment(&session.id));
        let client = self.client.clone();
        desktop_core::spawn(async move {
            let _ = client
                .post::<serde_json::Value>(&path, &json!({"throughSequence":sequence}))
                .await;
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
                let horizontal = *direction == crate::layout::Direction::Right;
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
        div()
            .id(name.clone())
            .size_full()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .when(split, |d| {
                d.border_1().border_color(if focused {
                    cx.theme().primary.opacity(0.65)
                } else {
                    cx.theme().border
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
            .child(content)
            .into_any_element()
    }
}
