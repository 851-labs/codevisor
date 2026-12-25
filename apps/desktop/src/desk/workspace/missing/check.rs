use super::{Arc, Desk, Gap, Reset, Target, missing_response};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, navigation::Machine, segment, sync};
use desktop_ui::run_in;
use gpui::{App, Context, Window};
use serde_json::{Value, json};

const CHANGED: &str = "This tab changed. Check the current workspace before resetting it.";

impl Target {
    async fn verify(&self, host: Client, machine: Machine, owner: Client) -> Result<()> {
        let id = self.pane.session_id().context(CHANGED)?;
        owner.verify_connection().await?;
        let response = owner
            .get::<Value>(&format!("/v1/sessions/{}", segment(id)))
            .await;
        if !missing_response(&response) {
            response.context("Couldn’t confirm that this chat is missing.")?;
            anyhow::bail!("The chat is available again. Refreshing the workspace.");
        }
        if owner.connection_id() != host.connection_id() {
            owner.verify_connection().await?;
        }
        let nav = sync::verified_navigation(host.clone(), &machine).await?;
        ensure!(
            self.matches(&nav, &machine.id, owner.connection_id()),
            CHANGED
        );
        ensure!(
            owner.connection_id() != host.connection_id() || nav.session(id).is_none(),
            CHANGED
        );
        Ok(())
    }
}

impl Desk {
    fn reset_owner(&self, target: &Target, cx: &App) -> Option<Client> {
        if !self.visible
            || self.archived()
            || self.modal_open()
            || self.current()?.id != target.pane.id
            || self.checking_close
            || self.views.contains_key(&target.pane.id)
        {
            return None;
        }
        let Gap::Missing(owner) = self.gap(self.current()?, cx)? else {
            return None;
        };
        if !target.matches(&self.nav, &self.machine.id, owner) {
            return None;
        }
        self.session_client(target.pane.resource_server_id.as_deref())
    }

    pub(super) fn reset_chat_tab(
        &mut self,
        target: Target,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        if self.resetting_tab.is_some() {
            return;
        }
        let Some(owner) = self.reset_owner(&target, cx) else {
            self.notice = Some(CHANGED.into());
            cx.notify();
            return;
        };
        let host = self.client.clone();
        let machine = self.machine.clone();
        let target = Arc::new(target);
        self.resetting_tab = Some(Reset {
            target: target.clone(),
            closing: false,
        });
        self.notice = None;
        cx.notify();
        run_in(
            window,
            cx,
            async move { target.verify(host, machine, owner).await },
            Self::checked_tab,
        )
        .detach();
    }

    fn checked_tab(&mut self, result: Result<()>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(mut reset) = self.resetting_tab.take() else {
            return;
        };
        let target = reset.target.clone();
        if let Err(error) = result {
            self.notice = Some(error.to_string());
            self.refresh();
            if let Some(peer) = self.peer(target.owner) {
                peer.read(cx).refresh();
            }
            return;
        }
        if self.reset_owner(&target, cx).is_none() {
            self.notice = Some(CHANGED.into());
            return;
        }
        reset.closing = true;
        self.resetting_tab = Some(reset);
        let path = format!(
            "/v1/workspaces/{}/panes/{}/close",
            segment(&target.pane.workspace_id),
            segment(&target.pane.id)
        );
        let client = self.client.clone();
        run_in(
            window,
            cx,
            async move { client.post::<Value>(&path, &json!({})).await },
            move |desk, result, window, cx| {
                if !desk
                    .resetting_tab
                    .as_ref()
                    .is_some_and(|r| r.pending(&target))
                {
                    return;
                }
                if let Err(error) = result {
                    desk.resetting_tab = None;
                    desk.notice = Some(format!("Couldn’t reset this tab. {error}"));
                    desk.refresh();
                    return;
                }
                if !target.matches(&desk.nav, &desk.machine.id, target.owner) {
                    desk.resetting_tab = None;
                    desk.refresh();
                    return;
                }
                desk.nav.panes.retain(|pane| pane.id != target.pane.id);
                desk.reconcile(window, cx);
                desk.show(false, window, cx);
            },
        )
        .detach();
    }
}
