use super::{Change, Client, Detail, FollowUpSettings, Pick, Result, SessionApi, Uuid, ensure};
use crate::Setting;
use anyhow::Context;
use std::{collections::HashSet, time::Duration};

const MISSING: &str = "The selected chat setting is no longer available.";

impl FollowUpSettings {
    fn validate(&self) -> Result<()> {
        let mut ids = HashSet::new();
        for change in self
            .model
            .iter()
            .chain(self.parameters.values())
            .chain(self.mode.iter())
        {
            ensure!(
                !change.action.is_nil()
                    && ids.insert(change.action)
                    && !change.value.is_empty()
                    && change.from != change.value,
                "The saved settings are invalid."
            );
        }
        if let Some(model) = &self.model {
            ensure!(model.from == self.original && self.field.is_some(), MISSING);
        }
        ensure!(
            !self.harness.is_empty()
                && self
                    .field
                    .as_ref()
                    .is_none_or(|id| !id.is_empty() && !self.parameters.contains_key(id)),
            MISSING
        );
        Ok(())
    }

    pub(super) fn step(
        &self,
        detail: &Detail,
        server: &str,
        workspace: &str,
        session: &str,
    ) -> Result<Option<(Pick, Uuid)>> {
        self.validate()?;
        let chat = &detail.session;
        ensure!(
            !detail.runner
                && !server.is_empty()
                && !session.is_empty()
                && !workspace.is_empty()
                && chat.id == session
                && chat.workspace_id.as_deref() == Some(workspace)
                && chat.server_id == server
                && chat.is_archived != Some(true)
                && chat.harness_id == self.harness
                && chat.harness_account_id == self.account,
            "The chat or its account changed."
        );
        let mut pending = None;
        if let Some(id) = &self.field {
            let setting = option(detail, id)?;
            ensure!(setting.model(), MISSING);
            if let Some(model) = &self.model {
                pending = config_pick(setting, model)?;
            } else {
                ensure!(
                    setting.current_value == self.original,
                    "The chat model changed."
                );
            }
        } else {
            ensure!(!detail.options().iter().any(Setting::model), MISSING);
        }
        if pending.is_none() {
            for (id, change) in &self.parameters {
                let setting = option(detail, id)?;
                ensure!(
                    !setting.model() && (setting.parameter() || setting.mode()),
                    MISSING
                );
                pending = pending.or(config_pick(setting, change)?);
            }
        }
        if let Some(mode) = &self.mode
            && mode.needed(detail.current_mode().context(MISSING)?)?
            && pending.is_none()
        {
            pending = Some((Pick::Mode(mode.value.clone()), mode.action));
        }
        Ok(pending)
    }

    pub(super) fn started(detail: &Detail, message: Option<&str>) -> bool {
        detail.has_agent()
            && match message {
                Some(id) => !id.is_empty() && detail.echoed(id, None),
                None => detail.goal.is_some(),
            }
    }

    pub async fn apply(
        &self,
        client: Client,
        workspace: &str,
        session: &str,
        message: Option<&str>,
    ) -> Result<()> {
        ensure!(!client.is_runner(), MISSING);
        let server = client
            .verified_machine()
            .await
            .context("Couldn’t verify the chat’s machine.")?
            .id;
        let api = SessionApi::new(client, session);
        let mut applied = HashSet::new();
        let mut waits = [100, 250, 500, 1000, 2000].into_iter();
        loop {
            let mut detail = api
                .detail(None)
                .await
                .context("Couldn’t load chat settings.")?;
            ensure!(
                detail.session.server_id == server && detail.belongs_to(session),
                "The chat changed."
            );
            if applied.is_empty()
                && let Some(id) = message
                && !detail.echoed(id, None)
                && let Some(gap) = detail.gap(0)?
            {
                detail.earlier_echoes = gap
                    .read(&api)
                    .await
                    .context("Couldn’t verify the first message.")?;
            }
            if applied.is_empty() && !Self::started(&detail, message)
                || self.field.is_some() && detail.options().is_empty()
                || self.mode.is_some() && detail.current_mode().is_none()
            {
                let delay = waits
                    .next()
                    .context("The chat is still loading its settings.")?;
                tokio::time::sleep(Duration::from_millis(delay)).await;
                continue;
            }
            let next = self.step(&detail, &server, workspace, session)?;
            api.client
                .verify_connection()
                .await
                .context("The chat’s machine is unavailable.")?;
            let Some((pick, action)) = next else {
                return Ok(());
            };
            ensure!(
                applied.insert(action),
                "The chat didn’t confirm the new settings."
            );
            api.apply(&pick, action)
                .await
                .context("The chat didn’t confirm the new settings.")?;
        }
    }
}

fn option<'a>(detail: &'a Detail, id: &str) -> Result<&'a Setting> {
    let mut options = detail.options().iter().filter(|setting| setting.id == id);
    let setting = options.next().context(MISSING)?;
    ensure!(
        !id.is_empty()
            && options.next().is_none()
            && !detail
                .session
                .unavailable_config_selections
                .contains_key(id)
            && detail
                .session
                .config_selections
                .get(id)
                .is_none_or(|saved| *saved == setting.current_value),
        "Chat settings changed or are unavailable."
    );
    Ok(setting)
}

fn config_pick(setting: &Setting, change: &Change) -> Result<Option<(Pick, Uuid)>> {
    ensure!(setting.offers(&change.value), MISSING);
    Ok(change.needed(&setting.current_value)?.then(|| {
        (
            Pick::Config {
                id: setting.id.clone(),
                value: change.value.clone(),
            },
            change.action,
        )
    }))
}
