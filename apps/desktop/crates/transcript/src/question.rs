use serde::{Deserialize, Deserializer, Serialize};
use std::collections::BTreeMap;

pub const EXIT_PLAN: &str = "exit_plan_mode";
pub const IMPLEMENT: &str = "Implement plan";
pub const REFINE: &str = "Keep planning";

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub question_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub message: String,
    pub questions: Vec<Spec>,
    #[serde(skip)]
    pub approval: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct Spec {
    pub id: String,
    pub question: String,
    #[serde(deserialize_with = "nullable")]
    pub options: Vec<OptionRow>,
    #[serde(deserialize_with = "nullable")]
    pub multi_select: bool,
    #[serde(deserialize_with = "nullable")]
    pub allows_other: bool,
    #[serde(deserialize_with = "nullable")]
    pub is_secret: bool,
    #[serde(deserialize_with = "nullable")]
    pub is_approval: bool,
    pub back_option_label: Option<String>,
    pub presentation: Option<String>,
    pub plugin_setup: Option<PluginRequest>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct OptionRow {
    pub label: String,
    #[serde(default, deserialize_with = "nullable")]
    pub description: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginRequest {
    pub plugin: String,
    pub catalog_id: Option<String>,
    pub server_id: Option<String>,
    pub name: String,
    pub description: Option<String>,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub auth: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Answer {
    pub answers: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

pub type Answers = BTreeMap<String, Answer>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Setup {
    ComputerUse,
    Chrome,
}

impl Setup {
    pub(crate) fn from_presentation(presentation: &str) -> Option<Self> {
        match presentation {
            "browserExtensionSetup" | "browserExtensionWaiting" | "browserExtensionUpdate" => {
                Some(Self::Chrome)
            }
            "computerUsePermissions" => Some(Self::ComputerUse),
            _ => None,
        }
    }
}

impl Request {
    pub fn plan() -> Self {
        Self {
            question_id: "codex-plan-approval".into(),
            message: String::new(),
            questions: vec![Spec {
                id: EXIT_PLAN.into(),
                question: "Ready to implement this plan?".into(),
                options: vec![
                    OptionRow {
                        label: IMPLEMENT.into(),
                        description: "Start building".into(),
                    },
                    OptionRow {
                        label: REFINE.into(),
                        description: "Keep refining in plan mode".into(),
                    },
                ],
                ..Default::default()
            }],
            approval: true,
        }
    }

    pub fn active(pending: Option<Self>, plan: bool) -> Option<Self> {
        pending
            .filter(|request| !request.questions.is_empty())
            .or_else(|| plan.then(Self::plan))
    }

    pub fn caption(&self, page: usize) -> String {
        match self.questions.len() {
            1 => "Question".into(),
            count => format!("Question {} of {count}", page + 1),
        }
    }

    pub fn setup(&self) -> Option<Setup> {
        self.questions
            .iter()
            .find_map(|spec| Setup::from_presentation(spec.presentation.as_deref()?))
    }

    pub fn inline(&self) -> bool {
        !self.questions.is_empty()
            && self.setup().is_none()
            && self.questions.iter().all(|spec| spec.id != EXIT_PLAN)
    }

    pub fn in_turn(&self) -> bool {
        self.setup().is_some() || self.inline()
    }

    pub fn same_fields(&self, next: &Self) -> bool {
        self.question_id == next.question_id
            && self.approval == next.approval
            && self.questions == next.questions
    }
}

impl Spec {
    pub fn count(&self) -> usize {
        self.options.len() + usize::from(self.allows_other)
    }

    pub fn label(&self, index: usize) -> &str {
        let Some(row) = self.options.get(index) else {
            return "Other";
        };
        match (self.id.as_str(), row.label.as_str()) {
            (EXIT_PLAN, IMPLEMENT) => "Implement Plan",
            (EXIT_PLAN, REFINE) => "Request Changes",
            (_, label) => label,
        }
    }
}

pub fn option_title(label: &str) -> (String, bool) {
    const MARKER: &str = "(recommended)";
    let Some(start) = label.to_ascii_lowercase().find(MARKER) else {
        return (label.to_owned(), false);
    };
    let title = format!("{}{}", &label[..start], &label[start + MARKER.len()..]);
    if title.trim().is_empty() {
        return (label.to_owned(), false);
    }
    (title.trim().to_owned(), true)
}

impl PluginRequest {
    pub fn summary(&self) -> &str {
        let description = self.description.as_deref().unwrap_or_default().trim();
        if description.is_empty() {
            return &self.reason;
        }
        match description.find(". ") {
            Some(index) => &description[..=index],
            None => description,
        }
    }
}

fn nullable<'de, T: Deserialize<'de> + Default, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<T, D::Error> {
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}
