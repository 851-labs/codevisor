use crate::{
    TranscriptEvent, TranscriptPane,
    feed::Request,
    media,
    model::Content,
    rows::{self, Kind, Line, Row},
    tool::{Part, Tool},
};
use chrono::Utc;
use desktop_ui::{column, icon, muted, row};
use gpui::{AnyElement, Context, Div, FollowMode, Window, div, list, prelude::*, px};
use gpui_base::ElementExt;
use gpui_component::{ActiveTheme, Sizable, scroll::Scrollbar, spinner::Spinner};
use gpui_kit_assets::IconName;

impl Render for TranscriptPane {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.media
            .thumbnails
            .update(cx, |cache, cx| cache.begin_draw(cx));
        let mut root = column()
            .id("transcript-pane")
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::keyboard))
            .on_mouse_down_out(cx.listener(|pane, _, _, cx| pane.reset_selection(cx)))
            .capture_action(cx.listener(Self::select_transcript))
            .capture_action(cx.listener(Self::copy_selection))
            .size_full()
            .min_h_0()
            .min_w_0()
            .overflow_hidden()
            .text_size(px(13.))
            .text_color(cx.theme().foreground);

        if let Some(error) = self.connection.as_ref().or(self.media.error.as_ref()) {
            root = root.child(
                row()
                    .id("retry")
                    .w_full()
                    .justify_center()
                    .gap(px(6.))
                    .py(px(5.))
                    .text_size(px(12.))
                    .cursor_pointer()
                    .child(muted(error.clone(), cx).truncate())
                    .child(icon(IconName::RefreshCw, 12.))
                    .on_click(cx.listener(|pane, _, _, cx| {
                        pane.media.error = None;
                        pane.refresh(cx);
                    })),
            );
        }
        let mut area = self
            .selection_surface(cx)
            .child(list(self.list.clone(), cx.processor(Self::render_row)).size_full())
            .child(Scrollbar::vertical(&self.list));
        if !self.ready && self.connection.is_none() {
            area = area.child(
                row()
                    .absolute()
                    .inset_0()
                    .justify_center()
                    .child(Spinner::new().small()),
            );
        }
        if !self.list.is_following_tail() && !self.rows.is_empty() {
            area = area.child(
                row()
                    .absolute()
                    .bottom(px(10.))
                    .w_full()
                    .justify_center()
                    .child(
                        row()
                            .id("jump-to-latest")
                            .size(px(30.))
                            .justify_center()
                            .rounded_full()
                            .bg(cx.theme().background)
                            .shadow_sm()
                            .border_1()
                            .border_color(cx.theme().border)
                            .cursor_pointer()
                            .hover(|s| s.bg(cx.theme().accent))
                            .child(icon(IconName::ArrowDown, 15.))
                            .on_click(cx.listener(|pane, _, _, cx| {
                                pane.list.set_follow_mode(FollowMode::Tail);
                                cx.notify();
                            })),
                    ),
            );
        }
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
        if self.search.open {
            area = area.child(self.find_bar(cx));
        }
        root.child(area.contain_text_selection("conversation"))
            .children(self.preview(cx))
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
        self.load_visible(&r, cx);
        let (body, depth, gap) = match &r {
            Line::Message(row) => (self.body(index, row, cx), row.depth, row.gap),
            Line::Setup(s) => (self.setup(s, cx), 0, 14.),
            Line::Interaction(card) => (self.interaction(card, window, cx), 0, 14.),
        };
        let content = column()
            .w_full()
            .max_w(px(832.))
            .min_w_0()
            .pl(px(depth as f32 * 18.))
            .when(self.quote.highlighted.as_deref() == Some(r.id()), |s| {
                s.bg(cx.theme().primary.opacity(0.14)).rounded(px(8.))
            });
        row()
            .id(r.id().to_owned())
            .w_full()
            .min_w_0()
            .justify_center()
            .px(px(24.))
            .pt(px(if index == 0 { 28. } else { gap }))
            .when(index + 1 == self.rows.len(), |d| d.pb(px(28.)))
            .child(content.child(body))
            .into_any_element()
    }

    fn body(&mut self, index: usize, r: &Row, cx: &mut Context<Self>) -> AnyElement {
        let item = &r.turn.item;
        match &r.kind {
            Kind::Older => self.load_control(
                Request::Older(self.history.before.clone().unwrap_or_default()),
                "Load earlier messages",
                cx,
            ),
            Kind::Earlier => self.load_control(
                Request::Details(item.id.clone(), r.turn.earlier.clone().unwrap_or_default()),
                "Show earlier work",
                cx,
            ),
            Kind::Header {
                implementation,
                expandable,
                expanded,
            } => {
                let title = rows::worked(&r.turn, *implementation, Utc::now());
                let label = row()
                    .gap(px(6.))
                    .line_height(px(16.))
                    .text_size(px(12.))
                    .text_color(cx.theme().muted_foreground)
                    .child(title);
                if !expandable {
                    return label.into_any_element();
                }
                let id = r.id.clone();
                label
                    .id("disclosure")
                    .cursor_pointer()
                    .hover(|s| s.text_color(cx.theme().foreground))
                    .child(chevron(*expanded))
                    .on_click(cx.listener(move |pane, _, _, cx| pane.toggle(&id, cx)))
                    .into_any_element()
            }
            Kind::Group { label, expanded } => {
                let id = r.id.clone();
                row()
                    .id("tool-group")
                    .gap(px(6.))
                    .cursor_pointer()
                    .text_color(cx.theme().muted_foreground)
                    .hover(|style| style.text_color(cx.theme().foreground))
                    .child(div().truncate().child(label.clone()))
                    .child(chevron(*expanded))
                    .on_click(cx.listener(move |pane, _, _, cx| pane.toggle(&id, cx)))
                    .into_any_element()
            }
            Kind::EarlierSteps(count) => {
                let id = r.id.clone();
                let suffix = if *count == 1 { "" } else { "s" };
                row()
                    .id("earlier-steps")
                    .cursor_pointer()
                    .gap(px(5.))
                    .text_size(px(12.))
                    .text_color(cx.theme().muted_foreground)
                    .hover(|style| style.text_color(cx.theme().foreground))
                    .child(icon(IconName::ChevronsUp, 12.))
                    .child(format!("Show {count} earlier step{suffix}"))
                    .on_click(cx.listener(move |pane, _, _, cx| pane.toggle(&id, cx)))
                    .into_any_element()
            }
            Kind::User => {
                let mut stack = column().items_end().w_full().pl(px(40.)).gap(px(6.));
                if !item.attachments.is_empty() {
                    stack = stack.child(self.attachments(&r.id, &item.attachments, true, cx));
                }
                if !item.text.is_empty() {
                    stack = stack.child(self.document(index, r, cx));
                }
                stack.into_any_element()
            }
            Kind::Block(key) => match &r.turn.blocks[key].content {
                Content::Text(_) => self.document(index, r, cx).into_any_element(),
                Content::Compaction(status) => compaction(status, cx),
                Content::Tool(tool) => self.tool(r, tool, cx),
            },
            Kind::Compaction => compaction(item.compaction.as_deref().unwrap_or_default(), cx),
            Kind::Plan => column()
                .w_full()
                .min_w_0()
                .gap(px(10.))
                .p(px(14.))
                .border_1()
                .border_color(cx.theme().border)
                .rounded(px(12.))
                .child(
                    row()
                        .gap(px(6.))
                        .child(icon(IconName::ScrollText, 14.))
                        .child("Plan"),
                )
                .child(self.document(index, r, cx))
                .into_any_element(),
            Kind::Fragment(..) => self.document(index, r, cx).into_any_element(),
            Kind::PendingImage(name) => media::pending(name, cx),
            Kind::File(index) => self
                .attachment(
                    &r.id,
                    media::File::attachment(&item.attachments[*index]),
                    0,
                    false,
                    cx,
                )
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
            Kind::Error => row()
                .items_start()
                .gap(px(6.))
                .text_color(cx.theme().danger)
                .child(icon(IconName::CircleAlert, 14.))
                .child(
                    div()
                        .flex_1()
                        .child(item.stop_detail.clone().unwrap_or_default()),
                )
                .into_any_element(),
            Kind::Plugins => {
                let mut stack = column().gap(px(5.));
                for app in &item.apps {
                    stack = stack.child(muted(
                        format!(
                            "{} · {}",
                            app["serverName"].as_str().unwrap_or_default(),
                            app["toolName"].as_str().unwrap_or_default()
                        ),
                        cx,
                    ));
                }
                stack.into_any_element()
            }
        }
    }

    pub(crate) fn load_control(
        &self,
        request: Request,
        label: &str,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        if self.pending.contains(&request) {
            return row()
                .gap(px(6.))
                .child(Spinner::new().xsmall())
                .child(muted("Loading…", cx))
                .into_any_element();
        }
        let title = if let Some(error) = self.errors.get(&request) {
            format!("Retry · {error}")
        } else {
            label.to_owned()
        };
        row()
            .id("more")
            .cursor_pointer()
            .gap(px(5.))
            .text_size(px(12.))
            .text_color(cx.theme().muted_foreground)
            .hover(|s| s.text_color(cx.theme().foreground))
            .child(icon(IconName::ChevronsUp, 13.))
            .child(div().truncate().child(title))
            .on_click(cx.listener(move |pane, _, _, cx| pane.load(request.clone(), cx)))
            .into_any_element()
    }

    fn tool(&self, r: &Row, tool: &Tool, cx: &mut Context<Self>) -> AnyElement {
        let id = r.id.clone();
        let expanded = self.disclosure.tools.contains(&id);
        let expandable = tool.deferred.is_some()
            || !tool.parts.is_empty()
            || r.turn
                .blocks
                .values()
                .any(|b| b.parent.as_ref() == Some(&tool.id));
        let mut title = row()
            .gap(px(6.))
            .w_full()
            .min_w_0()
            .line_height(px(17.))
            .text_color(cx.theme().muted_foreground);
        if !tool.settled() && r.turn.item.is_generating {
            title = title.child(Spinner::new().xsmall());
        } else {
            title = title.child(icon(tool_icon(&tool.kind), 14.));
        }
        title = title.child(div().min_w_0().truncate().child(tool.title.clone()));
        if tool.added + tool.removed > 0 {
            title = title
                .child(
                    div()
                        .text_size(px(11.))
                        .text_color(cx.theme().success)
                        .child(format!("+{}", tool.added)),
                )
                .child(
                    div()
                        .text_size(px(11.))
                        .text_color(cx.theme().danger)
                        .child(format!("−{}", tool.removed)),
                );
        }
        if tool.status == "failed"
            || tool.status == "cancelled"
            || (expanded && tool.exit_code.is_some())
        {
            let status = tool
                .exit_code
                .map_or_else(|| tool.status.clone(), |code| format!("Exit {code}"));
            title = title.child(
                div()
                    .text_size(px(11.))
                    .when(tool.status == "failed", |s| s.text_color(cx.theme().danger))
                    .child(status),
            );
        }
        if !expandable {
            return title.into_any_element();
        }
        let title = title
            .id("tool")
            .cursor_pointer()
            .hover(|s| s.text_color(cx.theme().foreground))
            .child(chevron(expanded))
            .on_click(cx.listener(move |pane, _, _, cx| pane.toggle(&id, cx)));
        let mut stack = column().min_w_0().w_full().gap(px(6.)).child(title);
        if expanded {
            let mut detail = column().min_w_0().w_full().pl(px(20.)).gap(px(8.));
            if let Some(request) = r.tool_request() {
                detail = detail.child(self.load_control(request, "Load details", cx));
            }
            for (i, part) in tool.parts.iter().enumerate() {
                detail = detail.child(self.part(part, i, &r.id, !tool.settled(), cx));
            }
            stack = stack.child(detail);
        }
        stack.into_any_element()
    }

    fn part(
        &self,
        part: &Part,
        index: usize,
        id: &str,
        live: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        match part {
            Part::File(path) => {
                let path = path.clone();
                link_row(IconName::File, path.clone(), cx)
                    .id(("file", index))
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.emit(TranscriptEvent::OpenFile(path.clone()))
                    }))
                    .into_any_element()
            }
            Part::Source { label, uri } => {
                let uri = uri.clone();
                let host = url::Url::parse(&uri)
                    .ok()
                    .and_then(|u| u.host_str().map(str::to_owned));
                link_row(IconName::Globe, label.clone(), cx)
                    .id(("source", index))
                    .children(host.map(|name| muted(name, cx).text_size(px(11.))))
                    .child(icon(IconName::ExternalLink, 11.))
                    .on_click(
                        cx.listener(move |pane, _, window, cx| pane.open_link(&uri, window, cx)),
                    )
                    .into_any_element()
            }
            Part::Code(output) => self.output(format!("{id}:code:{index}"), output, live, cx),
            Part::Attachment(file) => self
                .attachment(id, media::File::attachment(file), index, false, cx)
                .into_any_element(),
            Part::Image(target) => self
                .attachment(id, media::File::inline(target.clone()), index, false, cx)
                .into_any_element(),
        }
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

fn link_row(image: IconName, label: String, cx: &gpui::App) -> Div {
    row()
        .gap(px(6.))
        .min_w_0()
        .cursor_pointer()
        .text_color(cx.theme().link)
        .child(icon(image, 13.))
        .child(div().truncate().child(label))
}

fn chevron(expanded: bool) -> impl IntoElement {
    icon(
        if expanded {
            IconName::ChevronDown
        } else {
            IconName::ChevronRight
        },
        11.,
    )
}

fn tool_icon(kind: &str) -> IconName {
    match kind {
        "execute" => IconName::Terminal,
        "read" => IconName::BookOpen,
        "edit" | "move" | "delete" => IconName::FilePen,
        "web_search" | "fetch" => IconName::Globe,
        "image_generation" => IconName::Image,
        "search" => IconName::Search,
        "think" => IconName::Brain,
        "agent" | "subagent" => IconName::Bot,
        "question" => IconName::MessageSquareQuote,
        _ => IconName::Wrench,
    }
}
