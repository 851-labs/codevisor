use super::{Desk, REVIEW, WorkspaceEdit, runner::RunnerArchive, same_workspace};
use crate::desk::DeskEvent;
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, ConnectionId, navigation::Machine, segment};
use desktop_ui::run_in;
use gpui::{App, Context, Window};
use impact::Impact;
use serde::Deserialize;
use serde_json::json;
use std::{
    cell::RefCell,
    collections::HashMap,
    rc::{Rc, Weak},
};

const IN_PROGRESS: &str = "This workspace is already being archived.";
const PENDING: &str = "Finish or discard the pending chat before archiving this workspace.";

mod impact;

#[cfg(test)]
mod tests;

#[derive(Default)]
pub(in crate::desk) struct Archives {
    active: RefCell<HashMap<String, Weak<()>>>,
    pub(super) restores: super::restore::Restores,
}

impl Archives {
    pub(in crate::desk) fn active(&self, id: &str) -> bool {
        self.active
            .borrow()
            .get(id)
            .is_some_and(|lease| lease.strong_count() > 0)
    }

    pub(super) fn begin(&self, id: &str) -> Result<Rc<()>> {
        let mut active = self.active.borrow_mut();
        active.retain(|_, lease| lease.strong_count() > 0);
        ensure!(!active.contains_key(id), IN_PROGRESS);
        self.restores.cancel(id);
        let lease = Rc::new(());
        active.insert(id.to_owned(), Rc::downgrade(&lease));
        Ok(lease)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    workspace_id: String,
    archived: bool,
}

impl Receipt {
    fn confirm(&self, id: &str) -> Result<()> {
        ensure!(
            self.workspace_id.eq_ignore_ascii_case(id) && self.archived,
            "The machine didn’t confirm this archive. Refresh to check the workspace."
        );
        Ok(())
    }
}

pub(super) struct Archive {
    edit: WorkspaceEdit,
    client: Client,
    machine: Machine,
    runner: Option<RunnerArchive>,
    impact: Impact,
}

impl Archive {
    pub(super) fn capture(source: &Desk, owner: ConnectionId, id: &str, cx: &App) -> Result<Self> {
        let host = source.sidebar_desk(owner, cx).context(REVIEW)?;
        ensure!(
            !source
                .pending_rows(cx)
                .iter()
                .any(|row| row.server == host.machine.id && row.workspace.as_deref() == Some(id)),
            PENDING
        );
        let (edit, runner) = if host.client.is_runner() {
            host.runner_project().context(REVIEW)?;
            let ws = host.nav.workspace(id).context(REVIEW)?;
            let scope = RunnerArchive::capture(&host.nav, &host.machine.id, ws)?;
            scope.check_local(host, cx)?;
            (
                WorkspaceEdit {
                    workspace: ws.clone(),
                    machine: host.machine.name.clone(),
                    bot: None,
                },
                Some(scope),
            )
        } else {
            (host.editable_workspace(id, cx).context(REVIEW)?, None)
        };
        ensure!(!edit.workspace.is_archived, REVIEW);
        let impact = Impact::capture(
            &edit.workspace,
            &host.nav,
            source.sidebar_desks(cx).map(|desk| &desk.nav),
        );
        Ok(Self {
            edit,
            client: host.client.clone(),
            machine: host.machine.clone(),
            runner,
            impact,
        })
    }

    pub(super) fn message(&self) -> String {
        self.impact.message(
            &self.edit.workspace.name,
            &self.edit.machine,
            self.runner.is_some(),
        )
    }

    fn check(&self, source: &Desk, cx: &App) -> Result<()> {
        let current = Self::capture(
            source,
            self.client.connection_id(),
            &self.edit.workspace.id,
            cx,
        )?;
        ensure!(
            self.edit.same_target(&current.edit)
                && self.runner == current.runner
                && self.impact == current.impact,
            REVIEW
        );
        Ok(())
    }

    pub(super) fn begin(
        self,
        source: &mut Desk,
        window: &mut Window,
        cx: &mut Context<Desk>,
    ) -> Result<()> {
        self.check(source, cx)?;
        let host = source
            .sidebar_desk(self.client.connection_id(), cx)
            .context(REVIEW)?;
        let lease = host.archives.begin(&self.edit.workspace.id)?;
        if let Some(scope) = self.runner.clone() {
            let client = self.client.clone();
            let machine = self.machine.clone();
            let ws = self.edit.workspace.clone();
            run_in(
                window,
                cx,
                async move { scope.verify(&client, &machine, &ws).await },
                move |desk, result, window, cx| {
                    if let Err(error) = result.and_then(|_| self.check(desk, cx)) {
                        desk.notice = Some(format!("{error:#}"));
                    } else {
                        self.submit(lease, window, cx);
                    }
                },
            )
            .detach();
        } else {
            self.submit(lease, window, cx);
        }
        Ok(())
    }

    fn submit(self, lease: Rc<()>, window: &mut Window, cx: &mut Context<Desk>) {
        let id = self.edit.workspace.id.clone();
        let path = format!("/v1/workspaces/{}", segment(&id));
        let client = self.client.clone();
        let runner = self.runner.is_some();
        run_in(
            window,
            cx,
            async move {
                if runner {
                    client
                        .patch_no_content(&path, &json!({"isArchived":true}))
                        .await
                } else {
                    let receipt: Receipt =
                        client.post(&format!("{path}/archive"), &json!({})).await?;
                    receipt.confirm(&id)
                }
            },
            move |source, result, window, cx| {
                drop(lease);
                let owner = self.client.connection_id();
                let ws = &self.edit.workspace;
                let Some(host) = source.sidebar_desk(owner, cx) else {
                    return;
                };
                if !runner {
                    host.refresh();
                }
                if let Err(error) = result {
                    source.notice = Some(format!("{error:#}"));
                    return;
                }
                if source.visible
                    && source.client.connection_id() == owner
                    && source
                        .workspace()
                        .is_some_and(|selected| same_workspace(ws, selected))
                {
                    source.did_archive(&ws.id, window, cx);
                }
                if runner {
                    cx.emit(DeskEvent::RunnerArchived(owner));
                }
            },
        )
        .detach();
    }
}
