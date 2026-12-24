use super::chevron;
use crate::{
    TranscriptEvent, TranscriptPane, media,
    rows::Row,
    tool::{Part, Tool},
};
use desktop_ui::{column, icon, muted, row};
use gpui::{AnyElement, Context, Div, Role, div, prelude::*, px};
use gpui_component::{ActiveTheme, Sizable, spinner::Spinner};
use gpui_kit_assets::IconName;

impl TranscriptPane {
    pub(super) fn tool(&self, r: &Row, tool: &Tool, cx: &mut Context<Self>) -> AnyElement {
        let id = r.id.clone();
        let expanded = self.disclosure.tools.contains(&id);
        let has_children = r.turn.has_children(tool);
        let expandable = tool.deferred.is_some() || !tool.parts.is_empty() || has_children;
        let title = if (self.host.is_some() || self.subagent.is_some())
            && let Some(agent) = self.history.open_agent(&r.turn, tool)
        {
            self.subagent_header(r, tool, agent, expandable.then_some(expanded), cx)
        } else {
            let title = self.tool_title(r, tool, expanded, cx);
            if !expandable {
                return title.into_any_element();
            }
            title
                .id("tool")
                .role(Role::Button)
                .aria_expanded(expanded)
                .cursor_pointer()
                .hover(|s| s.text_color(cx.theme().foreground))
                .child(chevron(expanded))
                .on_click(cx.listener(move |pane, _, _, cx| pane.toggle(&id, cx)))
                .into_any_element()
        };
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

    fn tool_title(&self, r: &Row, tool: &Tool, expanded: bool, cx: &Context<Self>) -> Div {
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
        title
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
                let row_id = id.to_owned();
                link_row(IconName::File, path.clone(), cx)
                    .id(("file", index))
                    .on_click(cx.listener(move |pane, _, window, cx| {
                        if pane.subagent.is_some() {
                            pane.open_link(&row_id, &path, window, cx);
                        } else {
                            cx.emit(TranscriptEvent::OpenFile(path.clone()));
                        }
                    }))
                    .into_any_element()
            }
            Part::Source { label, uri } => {
                let uri = uri.clone();
                let row_id = id.to_owned();
                let host = url::Url::parse(&uri)
                    .ok()
                    .and_then(|u| u.host_str().map(str::to_owned));
                link_row(IconName::Globe, label.clone(), cx)
                    .id(("source", index))
                    .children(host.map(|name| muted(name, cx).text_size(px(11.))))
                    .child(icon(IconName::ExternalLink, 11.))
                    .on_click(cx.listener(move |pane, _, window, cx| {
                        pane.open_link(&row_id, &uri, window, cx)
                    }))
                    .into_any_element()
            }
            Part::Code(output) => self.output(format!("{id}:code:{index}"), output, live, cx),
            Part::Attachment(file) => self
                .attachment(
                    id,
                    media::File::attachment(file),
                    index,
                    media::Placement::Tool,
                    cx,
                )
                .into_any_element(),
            Part::Image(target) => self
                .attachment(
                    id,
                    media::File::inline(target.clone()),
                    index,
                    media::Placement::Tool,
                    cx,
                )
                .into_any_element(),
        }
    }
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
