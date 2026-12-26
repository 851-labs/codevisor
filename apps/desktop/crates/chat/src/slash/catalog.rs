use super::Skill;
use desktop_core::{Client, ServerError, download_name::is_portable_component, segment};
use reqwest::StatusCode;
use serde::Deserialize;

#[derive(Default, Deserialize)]
pub struct ComposerSkills {
    pub(crate) skills: Vec<Skill>,
}

impl ComposerSkills {
    pub async fn load(
        client: &Client,
        project: Option<&str>,
        session: Option<&str>,
    ) -> anyhow::Result<Self> {
        if client.is_runner() {
            return Ok(Self::default());
        }
        let mut path = String::from("/v1/composer-skills");
        if let Some(project) = project {
            path.push_str(&format!("?projectId={}", segment(project)));
        }
        if let Some(session) = session {
            let join = if project.is_some() { '&' } else { '?' };
            path.push_str(&format!("{join}sessionId={}", segment(session)));
        }
        match client.get(&path).await {
            Err(error)
                if error
                    .downcast_ref::<ServerError>()
                    .is_some_and(|e| e.status == StatusCode::NOT_FOUND) =>
            {
                let legacy: LegacyList = client.get("/v1/skills").await?;
                Ok(Self {
                    skills: legacy
                        .skills
                        .into_iter()
                        .filter_map(LegacySkill::suggestion)
                        .collect(),
                })
            }
            result => result,
        }
    }
}

#[derive(Deserialize)]
struct LegacyList {
    skills: Vec<LegacySkill>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacySkill {
    directory_name: String,
    #[serde(default, deserialize_with = "crate::nullable")]
    description: String,
    invalid: Option<bool>,
}

impl LegacySkill {
    fn suggestion(self) -> Option<Skill> {
        let name = self.directory_name;
        if self.invalid == Some(true)
            || !is_portable_component(&name)
            || name.starts_with('.')
            || name.contains(char::is_whitespace)
            || reserved(&name)
        {
            return None;
        }
        Some(Skill {
            name,
            description: self.description,
            invocation: String::new(),
            source: String::new(),
        })
    }
}

fn reserved(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "execute"
            | "browser-use"
            | "computer-use"
            | "codevisor"
            | "codevisor-agents"
            | "codevisor-bots"
            | "codevisor-machines"
            | "codevisor-clients"
            | "codevisor-messages"
            | "codevisor-events"
            | "codevisor-plugins"
            | "attaching-files"
            | "create-codevisor-plugin"
    )
}
