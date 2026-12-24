use super::{
    Detail, Echoes, Goal, HistoryPage, Message, Plan, Queued, Request, StateUpdate, Summary,
};
use crate::{
    action::{Action, Delivery, Effect, Prompt, SessionApi},
    submission::validate_runner_message,
};
use anyhow::{Context, Result, ensure};
use desktop_core::navigation::Project;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio::sync::OnceCell;
use uuid::Uuid;

#[derive(Clone, Default)]
pub(crate) struct Runner {
    request: Arc<OnceCell<OpenRequest>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenRequest {
    session: ExistingSession,
    transcript_limit: u64,
    #[serde(skip)]
    directory: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExistingSession {
    id: String,
    project_id: String,
    harness_id: &'static str,
}

#[derive(Deserialize)]
struct Opened {
    session: Summary,
    transcript: Transcript,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Transcript {
    #[serde(flatten)]
    page: Page,
    pending_question: Option<Request>,
    #[serde(default)]
    pending_plan_approval: bool,
    goal: Option<Goal>,
    session_plan: Option<Plan>,
    #[serde(default)]
    state_updates: Vec<StateUpdate>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Page {
    event_cursor: u64,
    items: Vec<Message>,
    next_before: Option<String>,
    has_more: bool,
    has_newer: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RunnerPrompt<'a> {
    message_id: &'a str,
    client_action_id: Uuid,
    text: &'a str,
    delivery: Delivery,
}

impl Runner {
    pub async fn detail(&self, api: &SessionApi) -> Result<Detail> {
        let device = api
            .client
            .runner_device()
            .filter(|id| !id.trim().is_empty())
            .context("Couldn’t verify this runner.")?;
        let request = self
            .request
            .get_or_try_init(|| async {
                let projects: Vec<Project> = api.client.get("/v1/projects").await?;
                OpenRequest::existing(&projects, &api.session, device)
            })
            .await?;
        api.client.verify_runner().await?;
        let opened = api
            .client
            .post(&format!("{}/open", api.path), request)
            .await?;
        let detail = request.detail(opened, device)?;
        Ok(detail.with_runner_queue(api.visible_queue().await?))
    }

    pub fn valid_message_id(id: &str) -> bool {
        !id.is_empty() && id.encode_utf16().count() <= 200
    }

    pub fn prompt(prompt: &Prompt) -> Result<impl Serialize + '_> {
        ensure!(
            !prompt.delivery.is_bot(),
            "Runner chats don’t support bots."
        );
        ensure!(
            Self::valid_message_id(&prompt.message_id),
            "Invalid message ID for this runner."
        );
        validate_runner_message(&prompt.text, !prompt.attachments.is_empty())
            .map_err(anyhow::Error::msg)?;
        Ok(RunnerPrompt {
            message_id: &prompt.message_id,
            client_action_id: prompt.client_action_id,
            text: &prompt.text,
            delivery: Delivery::Queue,
        })
    }

    pub fn answer(id: String, result: serde_json::Value) -> Result<Effect> {
        ensure!(
            result["queued"].as_bool() == Some(true),
            "The runner didn’t queue this answer."
        );
        Ok(Effect::AnswerQueued(id))
    }

    pub fn action(action: Action) -> Result<Action> {
        match action {
            Action::Stop | Action::Remove(_) | Action::Reorder(_) | Action::SendNow(_) => {
                Ok(action)
            }
            Action::Answer { id, answers, .. } => Ok(Action::Answer {
                id,
                answers,
                exit: None,
            }),
            Action::Update {
                ref text,
                ref attachments,
                ..
            } => {
                validate_runner_message(text, !attachments.is_empty())
                    .map_err(anyhow::Error::msg)?;
                Ok(action)
            }
            _ => anyhow::bail!("This action isn’t available on this runner."),
        }
    }
}

impl OpenRequest {
    fn existing(projects: &[Project], id: &str, device: &str) -> Result<Self> {
        let project = Project::runner_checkout(projects, device)?;
        ensure!(
            Uuid::parse_str(id).is_ok_and(|uuid| !uuid.is_nil()),
            "Invalid chat ID for this runner."
        );
        Ok(Self {
            session: ExistingSession {
                id: id.into(),
                project_id: project.id.clone(),
                harness_id: "codex",
            },
            transcript_limit: 64,
            directory: project.locations[0].folder_path.clone(),
        })
    }

    fn detail(&self, opened: Opened, device: &str) -> Result<Detail> {
        let Opened {
            session,
            transcript,
        } = opened;
        ensure!(
            session.id == self.session.id
                && session.server_id == device
                && session.cwd == self.directory
                && session
                    .project_id
                    .eq_ignore_ascii_case(&self.session.project_id)
                && session.harness_id == self.session.harness_id,
            "The runner opened a different chat."
        );
        let event_cursor = transcript.page.event_cursor;
        let page = transcript.page.history(&session.id, None)?;
        Ok(Detail {
            session,
            runner: true,
            read: None,
            prompt_queue: Vec::new(),
            event_cursor,
            next_before: page.next_before,
            pending_question: transcript.pending_question,
            pending_plan_approval: transcript.pending_plan_approval,
            goal: transcript.goal,
            session_plan: transcript.session_plan,
            update_gate: None,
            auto_resume: None,
            skills: None,
            state_updates: transcript.state_updates,
            conversation: Vec::new(),
            items: page.items,
            earlier_echoes: Echoes::default(),
        })
    }
}

impl Detail {
    fn with_runner_queue(mut self, mut queue: Vec<Queued>) -> Self {
        queue.retain(|item| !self.echoed(&item.id, item.attribution.as_ref()));
        self.prompt_queue = queue;
        self
    }
}

impl Page {
    pub(super) fn earlier(self, id: &str, before: u64, cursor: &mut u64) -> Result<HistoryPage> {
        ensure!(
            self.event_cursor >= *cursor,
            "The runner’s history changed while checking delivery."
        );
        *cursor = self.event_cursor;
        self.history(id, Some(before))
    }

    fn history(self, id: &str, before: Option<u64>) -> Result<HistoryPage> {
        ensure!(
            self.items
                .iter()
                .all(|item| item.session_id.as_deref() == Some(id)
                    && item
                        .sequence
                        .is_some_and(|seq| before.is_none_or(|limit| seq < limit))),
            "Transcript does not belong to this chat."
        );
        let next = self
            .next_before
            .as_deref()
            .map(str::parse::<u64>)
            .transpose()?;
        ensure!(
            self.has_newer == before.is_some()
                && self.has_more == next.is_some()
                && self
                    .items
                    .windows(2)
                    .all(|pair| pair[0].sequence < pair[1].sequence)
                && next
                    .is_none_or(|n| self.items.first().and_then(|item| item.sequence) == Some(n)),
            "Couldn’t verify this chat’s history."
        );
        Ok(HistoryPage {
            items: self.items,
            next_before: self.next_before,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::History;
    use serde_json::{Value, json};

    const CHAT: &str = "E874A304-C8EE-461F-A2A9-51BE95188B32";
    const PROJECT: &str = "87C02534-FDEE-41DD-9B4F-00AADCF322F8";

    fn summary() -> Value {
        json!({
            "id": CHAT, "serverId": "device", "projectId": PROJECT,
            "harnessId": "codex", "title": "History", "cwd": "/repo"
        })
    }

    fn project() -> Value {
        json!({
            "id": PROJECT, "name": "Sandbox",
            "locations": [{"serverId":"device", "folderPath":"/repo"}]
        })
    }

    fn existing(projects: Value) -> Result<OpenRequest> {
        let projects: Vec<Project> = serde_json::from_value(projects)?;
        OpenRequest::existing(&projects, CHAT, "device")
    }

    fn opened() -> Value {
        json!({
            "session": summary(),
            "transcript": {
                "eventCursor": 9, "items": [], "hasMore": false, "hasNewer": false,
                "stateUpdates": [], "setupActivities": []
            },
            "runtime": {"sessionId": CHAT, "configOptions": []}
        })
    }

    fn detail(response: Value, queue: Value) -> Result<Detail> {
        let detail =
            existing(json!([project()]))?.detail(serde_json::from_value(response)?, "device")?;
        let queue: Vec<Queued> = serde_json::from_value(queue)?;
        Queued::validate(&queue, &detail.session.id, true)?;
        Ok(detail.with_runner_queue(queue))
    }

    #[test]
    fn a_question_can_be_answered_without_an_unsupported_mode_change() {
        use crate::config::Pick;

        let answer = Runner::action(Action::Answer {
            id: "question".into(),
            answers: None,
            exit: Some(Pick::Mode("default".into())),
        });
        assert!(matches!(answer, Ok(Action::Answer { id, exit: None, .. }) if id == "question"));
        assert!(Runner::action(Action::Pick(Pick::Mode("default".into()))).is_err());
        assert!(
            Runner::action(Action::Plan {
                exit: None,
                follow_up: None
            })
            .is_err()
        );
        assert!(Runner::action(Action::Fork).is_err());
        let reply = Runner::answer("question".into(), json!({"queued":true}));
        assert!(matches!(reply, Ok(Effect::AnswerQueued(id)) if id == "question"));
        for body in [
            json!({"accepted":true}),
            json!({"queued":false}),
            json!({"queued":"true"}),
        ] {
            assert!(Runner::answer("question".into(), body).is_err());
        }
    }

    #[test]
    fn runners_support_queue_priority_and_text_edits_without_steering() {
        let prioritize = Runner::action(Action::SendNow("second".into()));
        assert!(matches!(prioritize, Ok(Action::SendNow(id)) if id == "second"));
        let edit = |text: &str, attachments| {
            Runner::action(Action::Update {
                id: "second".into(),
                text: text.into(),
                attachments,
            })
        };
        assert!(edit("changed", vec![]).is_ok());
        assert!(edit(" ", vec![]).is_err());
        let file = serde_json::from_value(json!({
            "fileId":"f", "name":"a", "mimeType":"text/plain", "sizeBytes":1, "kind":"file"
        }))
        .unwrap();
        assert!(edit("changed", vec![file]).is_err());
    }

    #[test]
    fn a_replacement_can_open_an_unlisted_chat_without_ever_requesting_creation() {
        let body = serde_json::to_value(existing(json!([project()])).unwrap()).unwrap();
        assert_eq!(
            body,
            json!({
                "session": {"id": CHAT, "projectId": PROJECT, "harnessId": "codex"},
                "transcriptLimit": 64
            })
        );
        assert!(existing(json!([])).is_err());
        assert!(existing(json!([project(), project()])).is_err());
        let mut foreign = project();
        foreign["locations"][0]["serverId"] = json!("old-device");
        assert!(existing(json!([foreign])).is_err());
        let mut missing = project();
        missing["locations"] = json!([]);
        assert!(existing(json!([missing])).is_err());
    }

    #[test]
    fn opening_binds_history_and_queue_to_the_verified_chat() {
        for field in ["id", "projectId", "serverId", "harnessId", "cwd"] {
            let mut response = opened();
            response["session"][field] = json!("other");
            assert!(detail(response, json!([])).is_err());
        }
        for foreign in [json!("other"), Value::Null] {
            let mut response = opened();
            response["transcript"]["items"] = json!([
                {"sequence":1, "role":"user", "messageId":"one", "sessionId":foreign}
            ]);
            assert!(detail(response, json!([])).is_err());
            let queue = json!([{"id":"one", "sessionId":foreign, "text":"queued"}]);
            assert!(detail(opened(), queue).is_err());
        }
    }

    #[test]
    fn open_and_queue_leave_one_echo_and_preserve_the_remaining_order() {
        let mut response = opened();
        response["session"]["projectId"] = json!(PROJECT.to_ascii_lowercase());
        response["session"]["sidebarState"] = json!("inProgress");
        response["transcript"]["items"] = json!([
            {"sequence":5, "role":"user", "sessionId":CHAT, "messageId":"now", "text":"latest"}
        ]);
        response["transcript"]["nextBefore"] = json!("5");
        response["transcript"]["hasMore"] = json!(true);
        let queue = json!([
            {"sessionId":CHAT, "id":"now", "text":"latest"},
            {"sessionId":CHAT, "id":"NOW", "text":"next"},
            {"sessionId":CHAT, "id":"hidden", "origin":"system", "text":"system"},
            {"sessionId":CHAT, "id":"last", "text":"last"}
        ]);
        let chat = detail(response, queue).unwrap();
        assert_eq!(chat.event_cursor, 9);
        assert!(chat.running());
        assert_eq!(chat.next_sequence(), 6);
        assert!(chat.echoed("now", None));
        assert!(chat.received("NOW"));
        assert!(!chat.echoed("NOW", None));
        assert!(!chat.received("hidden"));
        assert_eq!(
            chat.queue().map(|q| q.id.as_str()).collect::<Vec<_>>(),
            ["NOW", "last"]
        );
        assert_eq!(
            chat.reorder("last", "NOW").unwrap(),
            ["last", "hidden", "NOW"]
        );
        let mut history = History::default();
        history.update(&chat);
        assert_eq!(history.step("", true), Some("latest"));
        assert_eq!(history.before("latest"), Some("5"));
    }

    #[test]
    fn status_tracks_pending_turns_streaming_and_questions_without_an_agent_id() {
        let mut response = opened();
        let idle = detail(response.clone(), json!([])).unwrap();
        assert!(!idle.fresh());
        assert!(!idle.running());
        response["transcript"]["items"] = json!([
            {"sequence":1, "role":"assistant", "sessionId":CHAT, "isGenerating":true},
            {"sequence":2, "role":"user", "sessionId":CHAT, "origin":"event"}
        ]);
        assert!(detail(response.clone(), json!([])).unwrap().running());
        response["session"]["sidebarState"] = json!("waitingForUser");
        response["transcript"]["pendingQuestion"] = json!({
            "questionId":"q", "questions":[{"id":"one", "question":"Continue?"}]
        });
        response["transcript"]["sessionPlan"] = json!({
            "entries":[{"content":"Run","status":"pending"}]
        });
        let waiting = detail(response, json!([])).unwrap();
        assert!(waiting.waiting_for_user());
        assert!(!waiting.running());
        assert_eq!(waiting.approvals().unwrap().question_id, "q");
        assert_eq!(waiting.session_plan.unwrap().entries[0].content, "Run");
    }

    #[test]
    fn a_retry_cannot_infer_missing_delivery_from_a_broken_or_unrelated_page() {
        let page = json!({
            "eventCursor":10, "hasNewer":true, "hasMore":true, "nextBefore":"4",
            "items":[{"sessionId":CHAT,"sequence":4,"role":"user","messageId":"earlier"}]
        });
        let read = |raw| {
            let mut cursor = 9;
            serde_json::from_value::<Page>(raw)
                .unwrap()
                .earlier(CHAT, 6, &mut cursor)
        };
        assert_eq!(
            read(page.clone()).unwrap().next_before.as_deref(),
            Some("4")
        );
        let mut rewound = page.clone();
        rewound["eventCursor"] = json!(8);
        assert!(read(rewound).is_err());
        for key in ["sessionId", "sequence"] {
            let mut invalid = page.clone();
            invalid["items"][0][key] = Value::Null;
            assert!(read(invalid).is_err());
        }
        for next in [Value::Null, json!("2"), json!("6")] {
            let mut invalid = page.clone();
            invalid["nextBefore"] = next;
            assert!(read(invalid).is_err());
        }
    }
}
