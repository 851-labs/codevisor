use crate::question::{Answers, PluginRequest, Request, Setup, Spec};
use serde::{Deserialize, Deserializer, de::DeserializeOwned};
use serde_json::Value;
use std::sync::Arc;

mod questions;
mod summary;
mod update;
pub(crate) use questions::Questions;
pub(crate) use summary::Summary;
pub(crate) use update::plan_step;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Interaction {
    pub key: String,
    pub content: Content,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Content {
    Question(Arc<Request>),
    Summary(Summary),
    Setup(Setup, SetupState),
    Plugin(PluginRequest, PluginState),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SetupState {
    Pending,
    Completed,
    Declined,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PluginState {
    Pending,
    Connected,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Outcome {
    Answered,
    Cancelled,
    AutoResolved,
    Replied,
}

#[derive(Deserialize)]
struct QuestionRecord {
    id: String,
    kind: String,
    payload: Payload,
    answer: Option<Resolution>,
}

#[derive(Deserialize)]
struct Payload {
    message: Option<String>,
    questions: Vec<Spec>,
}

#[derive(Deserialize)]
pub(crate) struct Resolution {
    pub outcome: Outcome,
    pub answers: Option<Answers>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetupRecord {
    question_id: String,
    presentation: String,
    outcome: Option<Outcome>,
}

#[derive(Deserialize)]
struct PluginRecord {
    #[serde(alias = "setupId")]
    id: String,
    request: PluginRequest,
    state: PluginState,
}

impl Interaction {
    pub fn pending(request: Arc<Request>) -> Option<Self> {
        let content = if let Some(kind) = request.setup() {
            Content::Setup(kind, SetupState::Pending)
        } else if request.inline() {
            Content::Question(request.clone())
        } else {
            return None;
        };
        Some(Self::question(&request.question_id, content))
    }

    pub fn is_pending(&self) -> bool {
        matches!(
            self.content,
            Content::Question(_) | Content::Setup(_, SetupState::Pending)
        )
    }

    fn question(id: &str, content: Content) -> Self {
        Self {
            key: format!("question:{id}"),
            content,
        }
    }

    fn plugin(record: PluginRecord) -> Self {
        Self {
            key: format!("plugin:{}", record.id),
            content: Content::Plugin(record.request, record.state),
        }
    }

    pub fn resolved(request: &Request, answer: &Resolution) -> Option<Self> {
        let id = &request.question_id;
        if let Some(kind) = request.setup() {
            return Some(Self::setup(id, kind, Some(answer.outcome)));
        }
        if let Some(plugin) = request
            .questions
            .iter()
            .find_map(|q| q.plugin_setup.as_ref())
        {
            return (answer.outcome == Outcome::AutoResolved).then(|| {
                Self::plugin(PluginRecord {
                    id: id.clone(),
                    request: plugin.clone(),
                    state: PluginState::Connected,
                })
            });
        }
        if !request.inline() || answer.outcome == Outcome::Replied {
            return None;
        }
        Some(Self::question(
            id,
            Content::Summary(Summary::new(request, answer)),
        ))
    }

    fn setup(id: &str, kind: Setup, outcome: Option<Outcome>) -> Self {
        let state = match outcome {
            None => SetupState::Pending,
            Some(Outcome::Cancelled) => SetupState::Declined,
            Some(_) => SetupState::Completed,
        };
        Self::question(id, Content::Setup(kind, state))
    }
}

pub(crate) fn questions<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<Vec<Arc<Interaction>>, D::Error> {
    records(d, |record: QuestionRecord| {
        if record.kind != "question" {
            return None;
        }
        let request = Request {
            question_id: record.id,
            questions: record.payload.questions,
            message: record.payload.message.unwrap_or_default(),
            approval: false,
        };
        match record.answer {
            Some(answer) => Interaction::resolved(&request, &answer),
            None => Interaction::pending(Arc::new(request)),
        }
    })
}

pub(crate) fn setups<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<Arc<Interaction>>, D::Error> {
    records(d, |record: SetupRecord| {
        let kind = Setup::from_presentation(&record.presentation)?;
        Some(Interaction::setup(
            &record.question_id,
            kind,
            record.outcome,
        ))
    })
}

pub(crate) fn plugins<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<Arc<Interaction>>, D::Error> {
    records(d, |record| Some(Interaction::plugin(record)))
}

fn records<'de, D: Deserializer<'de>, T: DeserializeOwned>(
    d: D,
    convert: impl Fn(T) -> Option<Interaction>,
) -> Result<Vec<Arc<Interaction>>, D::Error> {
    let records = Option::<Vec<Value>>::deserialize(d)?.unwrap_or_default();
    Ok(records
        .into_iter()
        .filter_map(|value| serde_json::from_value(value).ok())
        .filter_map(convert)
        .map(Arc::new)
        .collect())
}
