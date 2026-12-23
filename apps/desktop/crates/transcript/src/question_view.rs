use crate::{
    Line, TranscriptPane,
    interaction::{Content, Interaction, PluginState, SetupState, Summary},
    question::{PluginRequest, Request, Setup, option_title},
};
use desktop_ui::{column, icon, muted, row};
use gpui::{
    AnyElement, App, Context, Div, FocusHandle, FontWeight, Role, Window, div, prelude::*, px,
};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;
use std::{rc::Rc, sync::Arc};

type Picker = dyn Fn(&Request, &mut Window, &mut App) -> Option<AnyElement>;
type Connect = dyn Fn(&PluginRequest, &mut Window, &mut App);

pub(crate) struct Host {
    bot: bool,
    focus: FocusHandle,
    picker: Box<Picker>,
    connect: Rc<Connect>,
}

impl TranscriptPane {
    /// Opt a live chat into question editing and plugin setup. Standalone panes keep
    /// the same history and disclosures without any mutation actions.
    pub fn with_interactions(
        mut self,
        focus: FocusHandle,
        picker: impl Fn(&Request, &mut Window, &mut App) -> Option<AnyElement> + 'static,
        connect: impl Fn(&PluginRequest, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.host = Some(Host {
            bot: false,
            focus,
            picker: Box::new(picker),
            connect: Rc::new(connect),
        });
        self
    }

    pub fn set_bot_conversation(&mut self, bot: bool, cx: &mut Context<Self>) {
        if let Some(host) = &mut self.host
            && host.bot != bot
        {
            host.bot = bot;
            for (index, row) in self.rows.iter().enumerate() {
                if matches!(row, Line::Interaction(_)) {
                    self.list.remeasure_items(index..index + 1);
                }
            }
            cx.notify();
        }
    }

    pub fn plugin_connected(&self, request: &PluginRequest) -> bool {
        self.rows
            .iter()
            .rev()
            .find_map(|row| {
                let Line::Interaction(card) = row else {
                    return None;
                };
                let Content::Plugin(plugin, state) = &card.content else {
                    return None;
                };
                (plugin.plugin == request.plugin && plugin.catalog_id == request.catalog_id)
                    .then_some(*state == PluginState::Connected)
            })
            .unwrap_or(false)
    }

    pub fn pending_question(&self) -> Option<&Request> {
        self.history.questions.current()
    }

    pub fn sync_question(&mut self, cursor: u64, request: Option<Request>, cx: &mut Context<Self>) {
        if self.history.questions.update(cursor, request.map(Arc::new)) {
            self.history.settle_pending();
            self.project(cx);
        }
    }

    pub fn complete_question(&mut self, request: &Request, cx: &mut Context<Self>) {
        if self.history.questions.complete(request) {
            self.project(cx);
        }
    }

    pub fn invalidate_question(&mut self, reveal: bool, cx: &mut Context<Self>) {
        let Some(card) = self.history.questions.card() else {
            return;
        };
        let Some(index) = self.rows.iter().rposition(|line| line.id() == card.key) else {
            return;
        };
        self.list.remeasure_items(index..index + 1);
        if reveal && !self.list.is_following_tail() {
            self.list.scroll_to_reveal_item(index);
        }
        cx.notify();
    }

    pub(crate) fn question_focus(&self, row: &Line) -> Option<FocusHandle> {
        if row.focuses_picker() {
            return self.host.as_ref().map(|host| host.focus.clone());
        }
        None
    }

    pub(crate) fn question_focused(&self, window: &Window, cx: &App) -> bool {
        self.host
            .as_ref()
            .is_some_and(|host| host.focus.contains_focused(window, cx))
    }

    pub(crate) fn interaction(
        &self,
        card: &Interaction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        if card.is_pending()
            && self
                .history
                .questions
                .card()
                .is_some_and(|active| active.key == card.key)
            && let Some(host) = &self.host
            && let Some(request) = self.pending_question()
            && let Some(body) = (host.picker)(request, window, cx)
        {
            let width = if request.inline() { 620. } else { 520. };
            return self.surface(width, 12., cx).child(body).into_any_element();
        }
        match &card.content {
            Content::Question(request) => self.read_only(request, cx),
            Content::Summary(summary) => self.summary(&card.key, summary, cx),
            Content::Setup(kind, state) => self.setup_request_row(*kind, *state, cx),
            Content::Plugin(plugin, state) => self.plugin(plugin, *state, cx),
        }
    }

    fn summary(&self, key: &str, summary: &Summary, cx: &Context<Self>) -> AnyElement {
        let expanded = self.disclosure.questions.contains(key);
        let title = row()
            .gap(px(8.))
            .text_color(cx.theme().muted_foreground)
            .font_weight(FontWeight::SEMIBOLD)
            .child(div().flex_1().min_w_0().child(summary.title.clone()));
        let card = self.surface(520., 10., cx);
        if summary.lines.is_empty() {
            return card.child(title).into_any_element();
        }

        let key = key.to_owned();
        let chevron = if expanded {
            IconName::ChevronDown
        } else {
            IconName::ChevronRight
        };
        let title = title
            .id("question-summary")
            .role(Role::Button)
            .aria_label(summary.title.clone())
            .aria_expanded(expanded)
            .cursor_pointer()
            .child(icon(chevron, 11.))
            .on_click(cx.listener(move |pane, _, _, cx| pane.toggle_summary(&key, cx)));
        card.child(title)
            .when(expanded, |card| {
                card.child(
                    column()
                        .pt(px(10.))
                        .gap(px(14.))
                        .children(summary.lines.iter().map(|line| {
                            column()
                                .gap(px(3.))
                                .child(
                                    div()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .child(line.question.clone()),
                                )
                                .child(line.answer.clone())
                        })),
                )
            })
            .into_any_element()
    }

    fn toggle_summary(&mut self, key: &str, cx: &mut Context<Self>) {
        let Some(index) = self.rows.iter().position(|line| line.id() == key) else {
            return;
        };
        if !self.disclosure.questions.remove(key) {
            self.disclosure.questions.insert(key.into());
        }
        self.list.pause_following_tail();
        self.list.remeasure_items(index..index + 1);
        cx.notify();
    }

    fn plugin(
        &self,
        request: &PluginRequest,
        state: PluginState,
        cx: &Context<Self>,
    ) -> AnyElement {
        let mut body = row()
            .gap(px(12.))
            .child(
                row()
                    .size(px(40.))
                    .flex_none()
                    .rounded(px(10.))
                    .bg(cx.theme().muted)
                    .justify_center()
                    .child(icon(IconName::Puzzle, 22.)),
            )
            .child(
                column()
                    .flex_1()
                    .min_w_0()
                    .gap(px(2.))
                    .child(
                        div()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(request.name.clone()),
                    )
                    .child(muted(request.summary().to_owned(), cx)),
            );
        if state == PluginState::Connected {
            body = body.child(
                row()
                    .gap(px(4.))
                    .text_color(cx.theme().muted_foreground)
                    .child(icon(IconName::Check, 13.))
                    .child("Connected"),
            );
        } else if request.server_id.is_none() && request.catalog_id.is_none() {
            body = body.child(muted("Unavailable", cx));
        } else if let Some(host) = &self.host {
            let connect = host.connect.clone();
            let request = request.clone();
            body = body.child(
                row()
                    .id("connect-plugin")
                    .role(Role::Button)
                    .aria_label(format!("Connect {}", request.name))
                    .rounded_full()
                    .cursor_pointer()
                    .bg(cx.theme().secondary)
                    .px(px(12.))
                    .py(px(5.))
                    .hover(|s| s.bg(cx.theme().accent))
                    .child("Connect")
                    .on_click(move |_, window, cx| connect(&request, window, cx)),
            );
        }
        self.surface(520., 12., cx).child(body).into_any_element()
    }

    fn surface(&self, width: f32, vertical: f32, cx: &App) -> Div {
        let bot = self.host.as_ref().is_some_and(|host| host.bot);
        let tint = if bot {
            0.08
        } else if cx.theme().is_dark() {
            0.1
        } else {
            0.05
        };
        column()
            .w_full()
            .max_w(px(width))
            .min_w_0()
            .self_start()
            .px(px(12.))
            .py(px(vertical))
            .rounded(px(if bot { 16. } else { 25. }))
            .text_size(px(13.))
            .line_height(px(17.))
            .bg(cx.theme().foreground.opacity(tint))
    }

    fn read_only(&self, request: &Request, cx: &App) -> AnyElement {
        let mut card = self.surface(620., 12., cx).gap(px(10.));
        if !request.message.is_empty() {
            card = card.child(muted(request.message.clone(), cx));
        }
        for (page, spec) in request.questions.iter().enumerate() {
            let header = column()
                .gap(px(4.))
                .child(
                    muted(request.caption(page), cx)
                        .text_size(px(11.))
                        .font_weight(FontWeight::MEDIUM),
                )
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(spec.question.clone()),
                );
            let options = column()
                .gap(px(2.))
                .children((0..spec.count()).map(|index| {
                    let (label, recommended) = option_title(spec.label(index));
                    row()
                        .gap(px(10.))
                        .px(px(10.))
                        .py(px(6.))
                        .text_color(cx.theme().muted_foreground)
                        .child(icon(IconName::Circle, 13.))
                        .child(div().min_w_0().font_weight(FontWeight::MEDIUM).child(label))
                        .when(recommended, |s| {
                            s.child(div().text_size(px(11.)).child("Recommended"))
                        })
                }));
            card = card.child(header).child(options);
        }
        card.into_any_element()
    }

    fn setup_request_row(&self, kind: Setup, state: SetupState, cx: &App) -> AnyElement {
        let title = match (kind, state) {
            (Setup::Chrome, SetupState::Pending) => "Connect Chrome",
            (Setup::Chrome, SetupState::Completed) => "Chrome connected",
            (Setup::Chrome, SetupState::Declined) => "Chrome not connected",
            (Setup::ComputerUse, SetupState::Pending) => "Allow Computer Use",
            (Setup::ComputerUse, SetupState::Completed) => "Computer Use allowed",
            (Setup::ComputerUse, SetupState::Declined) => "Computer Use not allowed",
        };
        let mut line = row()
            .gap(px(10.))
            .text_color(cx.theme().muted_foreground)
            .child(
                div()
                    .flex_1()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(title),
            );
        if state == SetupState::Completed {
            line = line.child(icon(IconName::CircleCheck, 16.).text_color(cx.theme().success));
        } else if state == SetupState::Declined {
            line = line.child(icon(IconName::Circle, 16.));
        }
        self.surface(520., 8., cx).child(line).into_any_element()
    }
}
