mod bubble;
mod cached;
mod cards;
mod delivery;
mod marker;
mod message;
mod scroll;
mod tool;
pub(crate) mod worked;

pub(crate) use bubble::MessageStyle;
pub(crate) use scroll::EarlierSteps;

use crate::{
    TranscriptPane,
    feed::Request,
    media,
    model::Content,
    rows::{Kind, Line, Row},
};
use desktop_media::keyboard;
use desktop_ui::{Activate, Spinner, column, icon, muted, row};
use gpui::{AnyElement, Context, Role, Window, div, list, prelude::*, px};
use gpui_base::ElementExt;
use gpui_component::{ActiveTheme, Sizable, scroll::Scrollbar};
use gpui_kit_assets::IconName;

pub(crate) fn inset_surface(cx: &gpui::App) -> gpui::Hsla {
    if cx.theme().is_dark() {
        cx.theme().background.blend(gpui::white().opacity(0.067))
    } else {
        gpui::rgb(0xf0f0f0).into()
    }
}

fn message_gap(row: &Row, cx: &gpui::App) -> f32 {
    use crate::segments::Break;
    let Kind::Fragment(_, range) = &row.kind else {
        return row.gap;
    };
    let metrics = desktop_ui::dimensions(cx).transcript;
    let spacing = match row.turn.projection().break_before(range.start) {
        Some(Break::List) => metrics.list_gap,
        Some(Break::Paragraph) => metrics.paragraph_gap,
        None => return row.gap,
    };
    spacing + crate::markdown::line_inset(metrics.line_height) * 2.
}

pub(crate) fn bottom_clearance(last: Option<&Kind>, conversation: bool, dock: Option<f32>) -> f32 {
    let reading_margin = 24.;
    let spacing = match last {
        Some(Kind::Fragment(..)) if !conversation => crate::rows::RESPONSE_GAP + reading_margin,
        Some(Kind::User) if !conversation => crate::rows::TURN_GAP + reading_margin,
        _ => 28.,
    };
    spacing + dock.unwrap_or_default()
}

impl Render for TranscriptPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.restore_find(window, cx);
        if self.media.viewer.is_none()
            && let Some(display) = self.cached_display()
        {
            return column()
                .id("transcript-pane")
                .size_full()
                .min_w_0()
                .min_h_0()
                .when(self.interactive(), |body| {
                    body.pb(px(desktop_ui::dimensions(cx).dock_top))
                })
                .child(display.view(self, cx));
        }
        self.plugins.begin_draw();
        if let Some(viewer) = self.bot_thread.viewer() {
            return column()
                .id("bot-thread-page")
                .size_full()
                .min_w_0()
                .min_h_0()
                .bg(cx.theme().background)
                .child(viewer.clone());
        }
        self.media
            .thumbnails
            .update(cx, |cache, cx| cache.begin_draw(cx));
        self.media
            .excerpts
            .update(cx, |cache, cx| cache.begin_draw(cx));
        let mut root = column()
            .id("transcript-pane")
            .track_focus(&self.focus)
            .when(self.media.viewer.is_some(), |root| {
                root.key_context(keyboard::MEDIA).on_action(cx.listener(
                    |pane, _: &keyboard::CloseMedia, window, cx| {
                        cx.stop_propagation();
                        pane.close_preview(window, cx);
                    },
                ))
            })
            .on_key_down(cx.listener(Self::keyboard))
            .on_mouse_down_out(cx.listener(|pane, _, _, cx| pane.reset_selection(cx)))
            .capture_action(cx.listener(Self::select_transcript))
            .when(self.workspace_page().is_none(), |root| {
                root.capture_action(cx.listener(Self::copy_selection))
            })
            .size_full()
            .min_h_0()
            .min_w_0()
            .overflow_hidden()
            .text_size(px(13.))
            .text_color(cx.theme().foreground)
            .children(self.bot_thread.header(cx));

        if self.media.preview_only {
            return root
                .absolute()
                .inset_0()
                .children(self.preview(window, cx))
                .children(self.file_menu_overlay());
        }
        if let Some(error) = &self.connection {
            root = root.child(
                row()
                    .id(if self.subagent.is_some() {
                        "connection-status"
                    } else {
                        "retry"
                    })
                    .w_full()
                    .justify_center()
                    .gap(px(6.))
                    .py(px(5.))
                    .text_size(px(12.))
                    .child(muted(error.clone(), cx).truncate())
                    .when(self.subagent.is_none(), |banner| {
                        banner
                            .cursor_pointer()
                            .child(icon(IconName::RefreshCw, 12.))
                            .on_click(cx.listener(|pane, _, _, cx| pane.refresh(cx)))
                    }),
            );
        }
        if self.media.viewer.is_none() {
            root = root.children(self.transfer_error(cx));
        }
        let mut area = self
            .selection_surface(cx)
            .child(list(self.list.clone(), cx.processor(Self::render_row)).size_full())
            .child(Scrollbar::vertical(&self.list));
        if self.subagent == Some(crate::subagent::Availability::Unavailable) {
            area = area.child(
                column()
                    .absolute()
                    .inset_0()
                    .items_center()
                    .justify_center()
                    .gap(px(6.))
                    .child("Agent Unavailable")
                    .child(muted("This agent is no longer in its chat's history.", cx)),
            );
        } else if self.bot_thread.is_reader() && self.ready && self.rows.is_empty() {
            area = area.child(
                row()
                    .absolute()
                    .inset_0()
                    .justify_center()
                    .child(muted("No messages yet", cx)),
            );
        } else if !self.ready && self.connection.is_none() && self.rows.is_empty() {
            area = area.child(
                row()
                    .absolute()
                    .inset_0()
                    .justify_center()
                    .child(Spinner::new().small()),
            );
        }
        area = self.scroll_controls(area, cx);
        if self.quote.missing {
            area = area.child(
                row()
                    .absolute()
                    .top(px(12.))
                    .w_full()
                    .justify_center()
                    .child(
                        muted("Quoted message not found", cx)
                            .bg(cx.theme().background)
                            .p(px(8.))
                            .rounded_full()
                            .shadow_sm(),
                    ),
            );
        }
        area = area.children(self.selection_button(cx));
        let area = area.contain_text_selection("conversation");
        let conversation = if self.search.open {
            column()
                .relative()
                .flex_1()
                .min_h_0()
                .w_full()
                .child(area)
                .child(self.find_bar(cx))
                .into_any_element()
        } else {
            area.into_any_element()
        };
        root.child(conversation)
            .children(self.sign_in_banner(cx))
            .children(self.plugin_overlay(window, cx))
            .children(self.preview(window, cx))
            .children(self.file_menu_overlay())
    }
}

impl TranscriptPane {
    fn render_row(
        &mut self,
        index: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let Some(r) = self.rows.get(index).cloned() else {
            return div().into_any_element();
        };
        self.prefetch.rendered(index);
        self.load_visible(&r, cx);
        let (body, gap) = match &r {
            Line::BotTyping => {
                let Some(conversation) = &self.conversation else {
                    return div().into_any_element();
                };
                let indicator =
                    conversation
                        .typing
                        .view(&self.history, conversation.log.writing, cx);
                (
                    row()
                        .id("bot-working")
                        .aria_label("Working")
                        .child(indicator)
                        .into_any_element(),
                    12.,
                )
            }
            Line::Message(row) => {
                let body = self.body(index, row, window, cx);
                let body = match row.timeline {
                    Some(marks) => marks.frame(row, body),
                    None => body,
                };
                (body, message_gap(row, cx))
            }
            Line::Setup(s) => (self.setup(s, cx), 14.),
            Line::Interaction(card) => (self.interaction(card, window, cx), 14.),
        };
        let (body, gap) = if let Some(layout) = crate::bot_history::Layout::at(&self.rows, index) {
            let gap = layout.gap;
            let unindented = r
                .message()
                .is_some_and(|message| matches!(message.kind, Kind::User | Kind::Notice));
            (self.bot_thread.bubble(body, layout, unindented, cx), gap)
        } else {
            (body, gap)
        };
        let content = column().w_full().max_w(px(832.)).min_w_0();
        row()
            .id(r.id().to_owned())
            .w_full()
            .min_w_0()
            .justify_center()
            .px(px(24.))
            .pt(px(if index == 0 { 28. } else { gap }))
            .when(index + 1 == self.rows.len(), |d| {
                d.pb(px(bottom_clearance(
                    r.message().map(|row| &row.kind),
                    self.conversation.is_some() || self.bot_thread.is_reader(),
                    (self.interactive() && !self.bot_thread.is_reader())
                        .then(|| desktop_ui::dimensions(cx).dock_top),
                )))
            })
            .child(content.child(body))
            .into_any_element()
    }

    fn body(
        &mut self,
        index: usize,
        r: &Row,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let item = &r.turn.item;
        match &r.kind {
            Kind::Older => {
                let Some(request) = self.earlier_request() else {
                    return div().into_any_element();
                };
                let label = if matches!(request, Request::EarlierActivity(_)) {
                    "Load earlier activity"
                } else {
                    "Load earlier messages"
                };
                self.load_control(request, label, cx)
            }
            Kind::Body(index) => {
                let resource = &item.unavailable[*index];
                let label = if item.plan_resource.as_ref() == Some(resource) {
                    "Couldn’t load the full plan · Retry"
                } else {
                    "Couldn’t load the full message · Retry"
                };
                self.load_control(Request::Body(resource.clone()), label, cx)
            }
            Kind::Earlier => self.load_control(
                Request::Details(item.id.clone(), r.turn.earlier.clone().unwrap_or_default()),
                "Show earlier work",
                cx,
            ),
            Kind::Header {
                implementation,
                expandable,
                expanded,
            } => self.worked_header(r, *implementation, expandable.then_some(*expanded), cx),
            Kind::Group {
                label,
                latest,
                expanded,
            } => self.tool_group(r, label, latest, *expanded, cx),
            Kind::EarlierSteps(count) => {
                let id = r.id.clone();
                let suffix = if *count == 1 { "" } else { "s" };
                let label = format!("Show {count} earlier step{suffix}");
                worked::line(worked::glyph("ellipsis", IconName::Ellipsis), None, cx)
                    .id("earlier-steps")
                    .role(Role::Button)
                    .aria_label(label.clone())
                    .aria_expanded(false)
                    .cursor_pointer()
                    .h(px(worked::LINE_HEIGHT))
                    .hover(|style| style.text_color(cx.theme().foreground))
                    .child(div().truncate().child(label))
                    .on_activate(cx.listener(move |pane, _, _, cx| pane.toggle(&id, cx)))
                    .into_any_element()
            }
            Kind::User => self.user_message(index, r, cx),
            Kind::Notice => muted(item.text.clone(), cx)
                .w_full()
                .text_center()
                .text_size(px(11.))
                .py(px(4.))
                .into_any_element(),
            Kind::Fork => marker::fork(&item.text, cx),
            Kind::Event(event) => marker::event(
                event,
                self.conversation.is_some(),
                self.host.is_some(),
                window,
                cx,
            ),
            Kind::Block(key) => match &r.turn.blocks[key].content {
                Content::Text(_) => self.document(index, r, cx).into_any_element(),
                Content::Compaction(status) => compaction(status, cx),
                Content::Tool(tool) => self.tool(r, tool, cx),
            },
            Kind::Compaction => compaction(item.compaction.as_deref().unwrap_or_default(), cx),
            Kind::Plan => cards::plan(self.document(index, r, cx), cx),
            Kind::Fragment(..) => self.document(index, r, cx).into_any_element(),
            Kind::PendingImage(name) => media::pending(name, cx),
            Kind::File(index, label) => self
                .attachment(
                    &r.id,
                    r.turn.projection().files[*index].clone(),
                    0,
                    media::Placement::Answer(label.as_deref()),
                    cx,
                )
                .into_any_element(),
            Kind::Waiting(waiting) => self.waiting_line(waiting, cx),
            Kind::Activity if r.timeline.is_some() => div()
                .line_height(px(worked::LINE_HEIGHT))
                .text_color(cx.theme().muted_foreground)
                .child(worked::label("Thinking", true, cx))
                .into_any_element(),
            Kind::Activity => row()
                .gap(px(6.))
                .child(Spinner::new().xsmall())
                .child(muted(
                    if r.turn.thinking {
                        "Thinking…"
                    } else {
                        "Working…"
                    },
                    cx,
                ))
                .into_any_element(),
            Kind::Error => self.turn_error(&r.turn, cx),
            Kind::Plugin(app) => self.plugin_card(index, app, window, cx),
        }
    }

    pub(crate) fn load_control(
        &self,
        request: Request,
        label: &str,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let earlier_work = matches!(request, Request::Details(..));
        if self.pending.contains(&request) {
            let spinner = Spinner::new().xsmall();
            let line = if earlier_work {
                worked::line(spinner, None, cx)
            } else {
                row().gap(px(6.)).child(spinner)
            };
            return line.child(muted("Loading…", cx)).into_any_element();
        }
        let title = if let Some(error) = self.errors.get(&request) {
            if self.subagent.is_some() {
                return muted(error.clone(), cx).into_any_element();
            }
            format!("Retry · {error}")
        } else {
            label.to_owned()
        };
        let line = if earlier_work {
            worked::line(worked::glyph("ellipsis", IconName::Ellipsis), None, cx)
        } else {
            row()
                .gap(px(5.))
                .text_size(px(12.))
                .text_color(cx.theme().muted_foreground)
                .child(icon(IconName::ChevronsUp, 13.))
        };
        line.id("more")
            .cursor_pointer()
            .hover(|s| s.text_color(cx.theme().foreground))
            .child(div().truncate().child(title))
            .on_click(cx.listener(move |pane, _, _, cx| pane.load(request.clone(), cx)))
            .into_any_element()
    }
}

fn compaction(status: &str, cx: &gpui::App) -> AnyElement {
    let text = match status {
        "started" => "Compacting context…",
        "failed" => "Context compaction failed",
        _ => "Context compacted",
    };
    row()
        .justify_center()
        .child(muted(text, cx).text_size(px(12.)))
        .into_any_element()
}

pub(crate) fn chevron(expanded: bool) -> impl IntoElement {
    icon(
        if expanded {
            IconName::ChevronDown
        } else {
            IconName::ChevronRight
        },
        11.,
    )
}
