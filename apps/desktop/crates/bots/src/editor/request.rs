use crate::{conversation::Bot, mascot::Mascot, models::Capability};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Clone)]
pub(crate) enum Target {
    Create,
    Edit(Bot),
    Fork(Bot),
}

pub(super) enum Request {
    Post(String, Value),
    Patch(String, Value),
}

impl Target {
    pub fn name(&self) -> String {
        match self {
            Self::Create => String::new(),
            Self::Edit(bot) => bot.name.clone(),
            Self::Fork(bot) => format!("{} (fork)", bot.name),
        }
    }

    pub fn edited(&self) -> Option<&Bot> {
        match self {
            Self::Edit(bot) => Some(bot),
            _ => None,
        }
    }

    pub fn saved_look(&self) -> Option<&Mascot> {
        match self {
            Self::Edit(bot) | Self::Fork(bot) => bot.mascot.as_ref(),
            Self::Create => None,
        }
    }

    pub fn confirm_title(&self) -> &'static str {
        match self {
            Self::Create => "Create",
            Self::Edit(_) => "Save",
            Self::Fork(_) => "Fork",
        }
    }

    pub(super) fn request(
        &self,
        id: Uuid,
        name: &str,
        mascot: &Mascot,
        model: Option<&Capability>,
        move_agents: bool,
        fork_machine: Option<&str>,
    ) -> Result<Request> {
        let name = name.trim();
        ensure!(!name.is_empty(), "A bot needs a name");
        ensure!(
            fork_machine.is_none() || matches!(self, Self::Fork(_)),
            "Only a fork can forward a bot to another machine."
        );
        if let Self::Edit(bot) = self {
            return Ok(Request::Patch(
                bot.path(),
                json!({"name": name, "mascot": mascot}),
            ));
        }

        let model = model.context("Choose a model")?;
        let mut body = json!({
            "id": id, "name": name, "mascot": mascot,
            "harnessId": model.harness.id, "configSelections": model.selections()
        });
        if let Self::Fork(bot) = self {
            body["moveAgents"] = json!(move_agents);
            if let Some(machine) = fork_machine {
                body["toMachine"] = json!(machine);
            }
            return Ok(Request::Post(format!("{}/fork", bot.path()), body));
        }
        body["symbolName"] = json!("sparkles");
        body["projectIds"] = json!([]);
        Ok(Request::Post("/v1/bots".into(), body))
    }
}

impl Request {
    pub async fn send(self, client: &Client) -> Result<Bot> {
        match self {
            Self::Post(path, body) => {
                let bot: Bot = client.post(&path, &body).await?;
                ensure!(
                    body["id"].as_str() == Some(bot.id.as_str()),
                    "The server returned a different bot."
                );
                Ok(bot)
            }
            Self::Patch(path, body) => {
                let bot: Bot = client.patch(&path, &body).await?;
                ensure!(bot.path() == path, "The server returned a different bot.");
                Ok(bot)
            }
        }
    }
}

#[cfg(test)]
mod tests;
