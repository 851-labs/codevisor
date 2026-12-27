use super::worked;
use crate::{
    TranscriptEvent, TranscriptPane, media,
    model::{Content, Key},
    rows::Row,
    tool::{Part, Tool},
    workflow::{Artwork, Integration},
};
use desktop_media::tool_icons;
use desktop_ui::{Activate, column, icon, muted, row};
use gpui::{AnyElement, Context, Div, Role, div, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

const CODEVISOR_MARK: &[u8] =
    include_bytes!("../../../../../../packages/swift/CodevisorUI/Symbols/codevisor-mark.svg");

impl TranscriptPane {
    pub(super) fn tool_group(
        &self,
        r: &Row,
        label: &str,
        latest: &Key,
        expanded: bool,
        cx: &Context<Self>,
    ) -> AnyElement {
        let Content::Tool(tool) = &r.turn.blocks[latest].content else {
            unreachable!("a tool group ends in a tool call")
        };
        let active = r.turn.item.is_generating && !tool.settled() && !expanded;
        let title = worked::line(self.tool_node(tool), Some(expanded), cx)
            .line_height(px(16.))
            .child(worked::label(label, active, cx));
        tool_button(r, title, label, expanded, cx)
    }

    pub(super) fn tool(&self, r: &Row, tool: &Tool, cx: &mut Context<Self>) -> AnyElement {
        let disclosure = self.disclosure.tool_state(r, tool);
        let title = if let Some(image) = r.image_activity(tool) {
            super::cards::generation(image, r.id.clone(), disclosure, cx)
        } else {
            self.tool_header(r, tool, disclosure, cx)
        };
        if disclosure != Some(true) || !tool.has_details() {
            return title;
        }
        let mut detail = column()
            .min_w_0()
            .w_full()
            .gap(px(8.))
            .pl(px(if r.timeline.is_some() {
                worked::GUTTER
            } else {
                20.
            }))
            .when(r.timeline.is_some() && r.depth == 0, |d| {
                d.pt(px(2.)).pb(px(6.))
            })
            .when(r.timeline.is_none() || r.depth > 0, |d| d.pt(px(6.)));
        if let Some(request) = r.tool_request() {
            detail = detail.child(self.load_control(request, "Load details", cx));
        }
        for (i, part) in tool.parts.iter().enumerate() {
            detail = detail.child(self.part(part, i, &r.id, tool, cx));
        }
        if tool.silent_command() {
            detail = detail.child(muted("No output", cx).text_size(px(12.)).italic());
        }
        column()
            .min_w_0()
            .w_full()
            .child(title)
            .child(detail)
            .into_any_element()
    }

    fn tool_header(
        &self,
        r: &Row,
        tool: &Tool,
        disclosure: Option<bool>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let leading = disclosure.filter(|_| r.depth == 0);
        let title = if (self.host.is_some() || self.subagent.is_some())
            && let Some(agent) = self.history.open_agent(&r.turn, tool)
        {
            if r.depth > 0 {
                return self.subagent_header(r, tool, agent, disclosure, cx);
            }
            worked::line(tool_icon("agent"), leading, cx)
                .child(self.subagent_header(r, tool, agent, None, cx))
        } else {
            let label = self
                .tool_title(r, tool, disclosure == Some(true), cx)
                .when_some(disclosure.filter(|_| r.depth > 0), |label, open| {
                    label.child(worked::indicator(open))
                });
            worked::line(self.tool_node(tool), leading, cx)
                .when(r.depth > 0, |line| line.min_h(px(16.)).line_height(px(16.)))
                .child(label)
        };
        match disclosure {
            Some(expanded) => tool_button(r, title, &tool.title, expanded, cx),
            None => title.into_any_element(),
        }
    }

    fn tool_node(&self, tool: &Tool) -> AnyElement {
        if let Some(integration) = &tool.integration {
            return self.integration_icon(integration);
        }
        tool_icon(&tool.kind)
    }

    fn tool_title(&self, r: &Row, tool: &Tool, expanded: bool, cx: &Context<Self>) -> Div {
        let active = !tool.settled() && r.turn.item.is_generating;
        let mut title = row()
            .gap(px(6.))
            .min_w_0()
            .child(worked::label(&tool.title, active, cx));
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
        let named_workflow = matches!(
            tool.integration,
            Some(Integration::Workflow { named: true, .. })
        );
        if (tool.status == "failed" && !named_workflow)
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

    fn integration_icon(&self, integration: &Integration) -> AnyElement {
        let remote = |source, symbol, side| {
            tool_icons::view(&self.client, Some(source), symbol, side).into_any_element()
        };
        match integration {
            Integration::Skills => worked::glyph("book", IconName::BookOpen),
            Integration::Discovery => tool_icon("search"),
            Integration::Workflow { icon, .. } => match icon.as_deref() {
                Some(Artwork::Site(icon)) => remote(icon, IconName::Globe, 12.),
                Some(Artwork::App(icon)) => remote(icon, IconName::Monitor, 15.),
                Some(Artwork::Mcp(icon)) => remote(icon, IconName::Network, 12.),
                Some(Artwork::Codevisor) => gpui_component::Icon::default()
                    .data(CODEVISOR_MARK)
                    .size(px(13.))
                    .into_any_element(),
                Some(Artwork::Browser) => worked::glyph("globe", IconName::Globe),
                Some(Artwork::Computer) => worked::glyph("display", IconName::Monitor),
                Some(Artwork::Plugin) | None => {
                    worked::glyph("puzzlepiece.extension", IconName::Puzzle)
                }
            },
        }
    }

    fn part(
        &self,
        part: &Part,
        index: usize,
        id: &str,
        tool: &Tool,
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
            Part::Code(output) => {
                let key = format!("{id}:code:{index}");
                if matches!(
                    tool.integration,
                    Some(Integration::Workflow { .. } | Integration::Skills)
                ) && let Some(panel) = output.integration_panel(&key, cx)
                {
                    return panel;
                }
                self.output(key, output, !tool.settled(), cx)
            }
            Part::Edit(edit) => {
                edit.render(self, format!("{id}:edit:{index}"), !tool.settled(), cx)
            }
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

fn tool_button(
    r: &Row,
    title: Div,
    label: &str,
    expanded: bool,
    cx: &Context<TranscriptPane>,
) -> AnyElement {
    let id = r.id.clone();
    let tool = r.tool();
    title
        .id(if tool.is_some() { "tool" } else { "tool-group" })
        .role(Role::Button)
        .aria_label(label.to_owned())
        .when_some(tool.and_then(|tool| tool.exit_code), |title, exit| {
            title.aria_value(format!("Exit {exit}"))
        })
        .aria_expanded(expanded)
        .cursor_pointer()
        .hover(|s| s.text_color(cx.theme().foreground))
        .on_activate(cx.listener(move |pane, _, _, cx| pane.toggle(&id, cx)))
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

fn tool_icon(kind: &str) -> AnyElement {
    let (symbol, fallback) = match kind {
        "execute" => ("terminal", IconName::Terminal),
        "read" => ("doc.text", IconName::FileText),
        "edit" => ("pencil", IconName::FilePen),
        "move" => ("arrow.right.doc.on.clipboard", IconName::FilePen),
        "delete" => ("trash", IconName::Trash),
        "fetch" => ("globe", IconName::Globe),
        "image_generation" => ("photo", IconName::Image),
        "search" | "web_search" => ("magnifyingglass", IconName::Search),
        "think" => ("brain", IconName::Brain),
        "agent" | "subagent" => ("wand.and.sparkles", IconName::WandSparkles),
        "question" => ("questionmark.bubble", IconName::MessageSquareQuote),
        _ => ("wrench.and.screwdriver", IconName::Wrench),
    };
    worked::glyph(symbol, fallback)
}
