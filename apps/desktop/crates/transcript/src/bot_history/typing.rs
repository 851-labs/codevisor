use crate::{
    TranscriptPane,
    model::{Content, History},
    tool::Tool,
};
use anyhow::Result;
use desktop_core::{Client, checked};
use desktop_media::preview;
use desktop_ui::{muted, row, run};
use gpui::{
    Animation, AnimationExt, App, Context, Div, Image, ImageFormat, RenderImage, Task, div, img,
    prelude::*, px,
};
use gpui_component::ActiveTheme;
use serde::{Deserialize, Serialize};
use std::{sync::Arc, time::Duration};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Step {
    Typing,
    Talking,
    Thinking,
}

impl Step {
    pub fn workflow(payload: &serde_json::Value, description: Option<&str>) -> Option<Self> {
        let calls = crate::tool::array(&payload["_meta"]["codevisorExecution"]["calls"]);
        let code = payload["rawInput"]["code"].as_str().unwrap_or_default();
        let invokes = |path: &str| {
            code.contains(path)
                || calls.iter().any(|call| {
                    call["path"]
                        .as_str()
                        .is_some_and(|name| name.ends_with(path))
                })
        };
        if invokes("messages.send") {
            return Some(Self::Typing);
        }
        if [
            "agents.start",
            "agents.message",
            "agents.answer",
            "agents.status",
            "agents.wait",
            "agents.debug.search",
            "agents.debug.item",
            "agents.debug.queue",
            "agents.debug.state",
            "agents.debug.update",
        ]
        .into_iter()
        .any(invokes)
        {
            return Some(Self::Talking);
        }
        description
            .is_none_or(|text| text.trim().is_empty())
            .then_some(Self::Thinking)
    }
}

pub(crate) struct Typing {
    image: Option<Arc<RenderImage>>,
    _request: Task<()>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bot {
    session_id: String,
    mascot: Option<Mascot>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Mascot {
    color: String,
    hat: String,
    hat_color: Option<String>,
    eyewear: String,
    eyewear_color: Option<String>,
}

impl Typing {
    pub(super) fn new(client: &Client, session: &str, cx: &mut Context<TranscriptPane>) -> Self {
        let client = client.clone();
        let session = session.to_owned();
        let renderer = cx.svg_renderer();
        let animated = !cx.reduce_motion();
        let request = run(
            cx,
            async move {
                let bots: Vec<Bot> = client.get("/v1/bots").await?;
                let Some(mascot) = bots
                    .into_iter()
                    .find(|bot| bot.session_id.eq_ignore_ascii_case(&session))
                    .and_then(|bot| bot.mascot)
                else {
                    return Ok(None);
                };
                let image = match animated {
                    true => load(&client, &mascot, true).await.ok(),
                    false => None,
                };
                let image = match image {
                    Some(image) => image,
                    None => load(&client, &mascot, false).await?,
                };
                let data =
                    tokio::task::spawn_blocking(move || image.to_image_data(renderer)).await??;
                Ok(Some(data))
            },
            |pane, result, _| {
                if let Some(conversation) = &mut pane.conversation
                    && let Ok(Some(image)) = result
                {
                    conversation.typing.image = Some(image);
                }
            },
        );
        Self {
            image: None,
            _request: request,
        }
    }

    pub fn release(&mut self, cx: &mut App) {
        if let Some(image) = self.image.take() {
            cx.drop_image(image, None);
        }
    }

    pub fn view(&self, history: &History, writing: bool, cx: &App) -> Div {
        let Some(image) = &self.image else {
            return dots(cx);
        };
        let label = activity(history, writing);
        row()
            .h(px(32.))
            .min_w_0()
            .gap(px(8.))
            .child(
                img(image.clone())
                    .id("working-mascot")
                    .size(px(26.))
                    .flex_none(),
            )
            .child(muted(label.to_owned(), cx).min_w_0().truncate())
    }
}

async fn load(client: &Client, mascot: &Mascot, animated: bool) -> Result<Image> {
    let (path, format) = if animated {
        ("/v1/bot-mascots/animation?loop=working", ImageFormat::Webp)
    } else {
        ("/v1/bot-mascots/image?framing=figure", ImageFormat::Png)
    };
    let request = client.request(reqwest::Method::GET, path)?.query(mascot);
    let bytes = preview::bytes(checked(request.send().await?).await?, 8 * 1024 * 1024).await?;
    Ok(Image::from_bytes(format, bytes))
}

fn activity(history: &History, writing: bool) -> &str {
    let active = history
        .turns
        .iter()
        .rev()
        .find(|turn| turn.item.is_generating);
    let mut running = active
        .into_iter()
        .flat_map(|turn| turn.blocks.values().rev())
        .filter_map(|block| match &block.content {
            Content::Tool(tool) if !tool.settled() && block.parent.is_none() => Some(tool.as_ref()),
            _ => None,
        });
    if running
        .clone()
        .any(|tool| tool.bot_step == Some(Step::Typing))
    {
        return "Typing…";
    }
    if running
        .clone()
        .any(|tool| tool.bot_step == Some(Step::Talking))
    {
        return "Talking to an agent…";
    }
    if let Some(tool) = running.next() {
        return step(tool);
    }
    if writing { "Typing…" } else { "Thinking…" }
}

fn step(tool: &Tool) -> &str {
    let label = tool.title.trim_end_matches(['.', '…']);
    if tool.bot_step == Some(Step::Thinking)
        || label.is_empty()
        || label == "Thinking"
        || (!tool.has_input && !label.contains(' '))
    {
        "Thinking…"
    } else {
        label
    }
}

fn dots(cx: &App) -> Div {
    row()
        .w(px(60.))
        .h(px(32.))
        .rounded_full()
        .justify_center()
        .gap(px(4.))
        .bg(cx.theme().foreground.opacity(0.08))
        .children((0..3usize).map(|index| {
            let dot = div()
                .size(px(8.))
                .rounded_full()
                .bg(cx.theme().muted_foreground);
            if cx.reduce_motion() {
                return dot.opacity(0.6).into_any_element();
            }
            let animation = Animation::new(Duration::from_millis(1200))
                .repeat_synced()
                .with_max_fps(30.);
            dot.with_animation(("typing-dot", index), animation, move |dot, t| {
                let pulse = (t * std::f32::consts::TAU - index as f32 * 0.7)
                    .sin()
                    .max(0.);
                dot.opacity(0.35 + 0.65 * pulse)
            })
            .into_any_element()
        }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{api::Item, model::Turn};
    use serde_json::json;

    #[test]
    fn sending_takes_priority_over_agent_work_until_the_call_settles() {
        let mut history = History::default();
        history.turns.push(Arc::new(Turn::new(Item {
            id: "turn".into(),
            role: "assistant".into(),
            is_generating: true,
            ..Item::default()
        })));
        let mut update = |revision, payload, expected| {
            history
                .turn_mut("turn")
                .unwrap()
                .live(revision, &payload)
                .unwrap();
            assert_eq!(activity(&history, false), expected);
        };
        update(
            1,
            json!({
                "sessionUpdate":"tool_call", "toolCallId":"agent", "statePosition":1,
                "title":"execute", "status":"in_progress",
                "_meta":{"codevisorExecution":{"calls":[{"path":"agents.wait"}]}}
            }),
            "Talking to an agent…",
        );
        let mut send = json!({
            "sessionUpdate":"tool_call", "toolCallId":"send", "statePosition":2,
            "title":"codevisor.execute", "status":"in_progress",
            "rawInput":{"code":"messages.send()"}
        });
        update(2, send.clone(), "Typing…");
        send["status"] = "completed".into();
        send["sessionUpdate"] = "tool_call_update".into();
        update(3, send, "Talking to an agent…");
    }
}
