mod check;
mod resume;
use super::{Chat, Existing, Identity, Launcher, Target};
use anyhow::{Context as _, Result, ensure};
pub(super) use check::{Started, State};
use desktop_chat::composer::ComposerConfig;
use desktop_core::{Client, navigation::Pane, segment};
use desktop_ui::run;
use gpui::{Context, EventEmitter, Task};
pub(super) use resume::Activity;
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub struct Promoted(pub Pane);

impl EventEmitter<Promoted> for Launcher {}

#[derive(Default)]
pub(super) enum Promotion {
    #[default]
    Home,
    Bound(u64),
    Waiting {
        restored: bool,
    },
    Running {
        _task: Task<()>,
    },
    Failed(&'static str),
    Locked,
}

impl Promotion {
    pub fn ready(&self) -> bool {
        matches!(self, Self::Home | Self::Bound(_))
    }

    fn accepts(&self, pane: &Pane, expected: &str) -> bool {
        if let Self::Bound(revision) = self
            && pane.session_id().is_none()
            && pane.revision >= *revision
        {
            return false;
        }
        !matches!(self, Self::Locked) && compatible(pane, expected)
    }
}

impl Launcher {
    pub fn pending_session(&self) -> Option<&str> {
        if matches!(self.promotion, Promotion::Locked) {
            return None;
        }
        self.draft.identity.pending_session()
    }

    pub fn reconcile_pane(&mut self, pane: Option<&Pane>, cx: &mut Context<Self>) -> bool {
        let Target::Pane(tab) = &self.draft.target else {
            return false;
        };
        let matches = pane.is_some_and(|pane| {
            tab.matches(pane, &self.draft.machine)
                && self
                    .pending_session()
                    .is_some_and(|id| self.promotion.accepts(pane, id))
        });
        if !matches {
            self.lock_pane(cx);
        } else if let Some(pane) = pane.filter(|pane| pane.session_id().is_some()) {
            if let Promotion::Bound(revision) = &mut self.promotion {
                *revision = (*revision).max(pane.revision);
                return true;
            }
            let notify = matches!(
                self.promotion,
                Promotion::Running { .. } | Promotion::Failed(_)
            );
            self.promotion = Promotion::Bound(pane.revision);
            self.reset_skills(cx);
            if notify {
                cx.emit(Promoted(pane.clone()));
            }
            cx.notify();
        }
        matches
    }

    pub(super) fn open_existing(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(pane) = self.draft.target.pane().map(str::to_owned) else {
            return false;
        };
        let Some(session) = self.pending_session().map(str::to_owned) else {
            return false;
        };
        self.draft.identity.resume_draft();
        self.save_draft(cx);
        self.lock_pane(cx);
        cx.emit(super::LaunchEvent::OpenExisting { pane, session });
        true
    }

    pub(crate) fn copying_attachments(&self) -> bool {
        self.attachments.staging()
    }

    pub(super) fn resume_after_staging(&mut self, cx: &mut Context<Self>) {
        if std::mem::take(&mut self.reconsider_after_staging) {
            cx.emit(super::LaunchEvent::RecheckSideChat);
        }
    }

    pub(crate) fn retain_on_start(&mut self, cx: &mut Context<Self>) -> bool {
        if self.attachments.staging() {
            self.reconsider_after_staging = true;
            return true;
        }
        if self.sending.is_some() || self.draft.identity.created() {
            return true;
        }
        self.save_draft(cx);
        self.lock_pane(cx);
        false
    }

    pub fn adopt_pane(&mut self, pane: &Pane, cx: &mut Context<Self>) -> bool {
        let Target::Pane(tab) = &self.draft.target else {
            return false;
        };
        let Some(id) = pane.session_id().filter(|id| !id.is_empty()) else {
            self.lock_pane(cx);
            return false;
        };
        if !tab.matches(pane, &self.draft.machine) {
            self.lock_pane(cx);
            return false;
        }
        if matches!(self.promotion, Promotion::Waiting { restored: false }) {
            self.draft.identity.adopt(id);
            self.save_draft(cx);
        }
        self.reconcile_pane(Some(pane), cx)
    }

    pub(super) fn lock_pane(&mut self, cx: &mut Context<Self>) {
        self.promotion = Promotion::Locked;
        self.stop_sending();
        self.menu = None;
        cx.notify();
    }

    pub(super) fn reserve_pane(&mut self, cx: &mut Context<Self>) {
        if self.draft.target.pane().is_none() {
            return;
        }
        let restored = self.pending_session().is_some();
        self.draft.identity.reserve();
        self.save_draft(cx);
        if self.draft.identity.created() {
            self.promotion = Promotion::Bound(0);
            return;
        }
        self.promotion = Promotion::Waiting { restored };
        let launcher = cx.weak_entity();
        cx.defer(move |cx| {
            let _ = launcher.update(cx, |this, cx| this.promote_if_ready(cx));
        });
    }

    pub(super) fn promote_if_ready(&mut self, cx: &mut Context<Self>) {
        if !matches!(self.promotion, Promotion::Waiting { .. }) {
            return;
        }
        let Target::Pane(tab) = &self.draft.target else {
            return;
        };
        let Some(harness) = self
            .draft
            .preferred
            .as_ref()
            .map(|key| key.0.as_str())
            .filter(|id| !id.is_empty())
            .or_else(|| ComposerConfig::first_harness(&self.catalog))
        else {
            return;
        };
        let client = self.client.clone();
        let machine = self.draft.machine.clone();
        let tab = tab.clone();
        let chat = Chat {
            ids: self.draft.identity.clone(),
            text: "New Chat".into(),
            harness: harness.to_owned(),
            settings: BTreeMap::new(),
        };
        let task = run(
            cx,
            async move { tab.promote(&client, &machine, &chat).await },
            |this, result, cx| match result {
                Ok(pane) => {
                    this.promotion = Promotion::Bound(pane.revision);
                    this.reset_skills(cx);
                    cx.emit(Promoted(pane));
                }
                Err(error) => this.promotion = Promotion::Failed(failure_message(&error)),
            },
        );
        self.promotion = Promotion::Running { _task: task };
        cx.notify();
    }

    pub(super) fn retry_promotion(&mut self, cx: &mut Context<Self>) {
        if matches!(self.promotion, Promotion::Failed(_)) {
            self.promotion = Promotion::Waiting { restored: true };
            self.promote_if_ready(cx);
        }
    }
}

impl Existing {
    fn matches(&self, pane: &Pane, machine: &str) -> bool {
        self.workspace.eq_ignore_ascii_case(&pane.workspace_id)
            && self.pane.eq_ignore_ascii_case(&pane.id)
            && pane
                .resource_server_id
                .as_deref()
                .is_none_or(|id| id == machine)
            && pane.provider_id == "codevisor"
            && pane.pane_type == "chat"
    }

    async fn current(&self, client: &Client) -> Result<Value> {
        let panes: Vec<Value> = client.get("/v1/workspace-panes").await?;
        panes
            .into_iter()
            .find(|pane| {
                pane["id"]
                    .as_str()
                    .is_some_and(|id| id.eq_ignore_ascii_case(&self.pane))
            })
            .context("The side chat pane is no longer available.")
    }

    async fn promote(&self, client: &Client, machine: &str, chat: &Chat) -> Result<Pane> {
        let pane: Pane = serde_json::from_value(self.current(client).await?)?;
        let session = chat
            .ids
            .pending_session()
            .context("Missing side chat session.")?;
        ensure!(
            self.matches(&pane, machine) && compatible(&pane, session),
            "The side chat pane has changed."
        );
        if pane.session_id().is_some() {
            return Ok(pane);
        }
        let path = format!(
            "/v1/workspaces/{}/panes/{}/promote-chat",
            segment(&self.workspace),
            segment(&self.pane)
        );
        let response: Value = client.post(&path, &chat.pane_body(self)).await?;
        let pane: Pane = serde_json::from_value(response["pane"].clone())?;
        self.validate(&pane, machine, &chat.ids)?;
        Ok(pane)
    }

    fn validate(&self, pane: &Pane, machine: &str, ids: &Identity) -> Result<()> {
        ensure!(
            self.matches(pane, machine)
                && pane.session_id().is_some_and(|session| ids
                    .pending_session()
                    .is_some_and(|id| id.eq_ignore_ascii_case(session))),
            "The side chat pane has changed."
        );
        Ok(())
    }

    pub(super) async fn bound(
        &self,
        client: &Client,
        machine: &str,
        ids: &Identity,
    ) -> Result<Value> {
        let raw = self.current(client).await?;
        let pane: Pane = serde_json::from_value(raw.clone())?;
        self.validate(&pane, machine, ids)?;
        Ok(raw)
    }

    pub(super) async fn prepare(
        &self,
        client: &Client,
        machine: &str,
        chat: &Chat,
        model_field: Option<&str>,
    ) -> Result<Value> {
        let raw = self.bound(client, machine, &chat.ids).await?;
        self.require_empty(client, machine, &chat.ids).await?;
        let session = chat
            .ids
            .pending_session()
            .context("Missing side chat session.")?;
        let path = format!("/v1/sessions/{}", segment(session));
        let update = json!({
            "title": super::start::title(&chat.text),
            "titleIntent": "fallback",
            "harnessId": chat.harness
        });
        client.patch::<Value>(&path, &update).await?;
        let mut settings = chat.settings.iter().collect::<Vec<_>>();
        settings.sort_by_key(|(id, _)| Some(id.as_str()) != model_field);
        for (id, value) in settings {
            self.require_empty(client, machine, &chat.ids).await?;
            client
                .post::<Value>(
                    &format!("{path}/config"),
                    &json!({"configId": id, "value": value}),
                )
                .await?;
        }
        Ok(raw)
    }
}

fn failure_message(error: &anyhow::Error) -> &'static str {
    match error
        .downcast_ref::<desktop_core::ServerError>()
        .map(|e| e.status.as_u16())
    {
        Some(401 | 403) => "Check your access to this machine, then retry chat setup.",
        Some(404 | 409 | 410) => "This tab may have changed. Check the workspace, then retry.",
        _ => "Couldn’t prepare this chat. Check your connection and retry.",
    }
}

fn compatible(pane: &Pane, expected: &str) -> bool {
    match pane.session_id() {
        Some(id) => expected.eq_ignore_ascii_case(id),
        None => pane.resource_id.is_none() && pane.resource_kind.is_none(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_failures_offer_recovery_without_showing_transport_or_server_details() {
        let problem = |status: &str| {
            anyhow::Error::new(desktop_core::ServerError {
                status: status.parse().unwrap(),
                message: "private request details".into(),
            })
            .context("private response")
        };
        assert!(failure_message(&problem("403")).contains("access"));
        assert!(failure_message(&problem("409")).contains("workspace"));
        for error in [
            problem("401"),
            problem("404"),
            problem("500"),
            anyhow::anyhow!("private transport details"),
        ] {
            let message = failure_message(&error);
            assert!(message.contains("retry"));
            assert!(!message.contains("private"));
        }
    }

    fn side() -> Existing {
        Existing {
            workspace: "host".into(),
            project: "project".into(),
            pane: "tab".into(),
            worktree: Some("tree".into()),
        }
    }

    fn placeholder() -> Pane {
        serde_json::from_value(json!({
            "workspaceId":"host","id":"tab","providerId":"codevisor","paneType":"chat",
            "title":"Side Chat","createdAt":"","revision":1
        }))
        .unwrap()
    }

    #[test]
    fn only_the_reserved_side_session_can_replace_the_placeholder() {
        let mut ids = Identity::default();
        ids.adopt("session");
        let tab = side();
        let mut pane = placeholder();
        assert!(tab.matches(&pane, "host"));
        assert!(compatible(&pane, "session"));
        assert!(tab.validate(&pane, "host", &ids).is_err());
        pane.resource_kind = Some("session".into());
        pane.resource_id = Some("SESSION".into());
        assert!(tab.validate(&pane, "host", &ids).is_ok());
        pane.resource_server_id = Some("other".into());
        assert!(tab.validate(&pane, "host", &ids).is_err());
        pane.resource_server_id = Some("host".into());
        assert!(!compatible(&pane, "other"));
        pane.workspace_id = "different".into();
        assert!(tab.validate(&pane, "host", &ids).is_err());
        pane.workspace_id = "host".into();
        pane.pane_type = "terminal".into();
        assert!(!tab.matches(&pane, "host"));
        assert!(!compatible(&pane, "session"));
    }

    #[test]
    fn stale_placeholders_do_not_unlock_or_replace_an_observed_session() {
        let mut pane = placeholder();
        let promotion = Promotion::Bound(2);
        assert!(promotion.accepts(&pane, "session"));
        pane.revision = 3;
        assert!(!promotion.accepts(&pane, "session"));
        pane.resource_kind = Some("session".into());
        pane.resource_id = Some("session".into());
        assert!(promotion.accepts(&pane, "session"));
        assert!(!Promotion::Locked.accepts(&pane, "session"));
    }

    #[test]
    fn deferred_promotion_keeps_the_host_and_does_not_start_an_agent() {
        let mut ids = Identity::default();
        ids.adopt("reserved");
        let chat = Chat {
            ids,
            text: "New Chat".into(),
            harness: "studio".into(),
            settings: BTreeMap::new(),
        };
        let request = chat.pane_body(&side());
        assert_eq!(request["title"], "New Chat");
        assert_eq!(request["session"]["id"], "reserved");
        assert_eq!(request["session"]["projectId"], "project");
        assert_eq!(request["session"]["workspaceId"], "host");
        assert_eq!(request["session"]["worktreeName"], "tree");
        assert_eq!(request["session"]["harnessId"], "studio");
        assert_eq!(request["session"]["deferAgentSession"], true);
        assert!(request.get("workspace").is_none());
    }
}
