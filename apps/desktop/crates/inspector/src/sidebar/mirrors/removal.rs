use super::*;
use desktop_core::{Client, ServerError, background};
use gpui::{PromptButton, PromptLevel, Window};
use std::time::Duration;

#[derive(Deserialize)]
struct Receipt {
    stopped: bool,
}

enum Outcome {
    Stopped,
    Changed,
    Uncertain,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Check {
    Ready,
    Rescan,
    Changed,
}

impl Mirror {
    pub(super) fn question(&self) -> String {
        format!("Remove mirrored files from “{}”?", self.machine.name)
    }

    fn details(&self) -> String {
        let text = "This stops syncing and removes the remote copy. The source workspace stays intact. If the machine is offline, removal will be retried.";
        self.copy_path()
            .map_or_else(|| text.into(), |path| format!("{text}\n\n{path}"))
    }

    pub(super) fn check(&self, current: &Self, rescanned: bool) -> Check {
        if !self.matches(&self.workspace_id, current) {
            return Check::Changed;
        }
        if current.pending_changes && !self.pending_changes {
            return if rescanned {
                Check::Changed
            } else {
                Check::Rescan
            };
        }
        Check::Ready
    }

    async fn remove(&self, client: &Client) -> anyhow::Result<Outcome> {
        let path = self.url();
        let mut rescanned = false;
        loop {
            client.verify_connection().await?;
            let current = match client.get::<Self>(&path).await {
                Ok(current) => current,
                Err(e)
                    if e.downcast_ref::<ServerError>()
                        .is_some_and(|e| e.status.as_u16() == 404) =>
                {
                    return Ok(Outcome::Changed);
                }
                Err(e) => return Err(e),
            };
            match self.check(&current, rescanned) {
                Check::Ready => break,
                Check::Changed => return Ok(Outcome::Changed),
                Check::Rescan => {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    rescanned = true;
                }
            }
        }
        if client
            .delete::<Receipt>(&path)
            .await
            .is_ok_and(|reply| reply.stopped)
        {
            Ok(Outcome::Stopped)
        } else {
            Ok(Outcome::Uncertain)
        }
    }
}

impl Inspector {
    pub(super) fn confirm_mirror(
        &mut self,
        mirror: Mirror,
        win: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.tab != Tab::Info
            || self.removing_mirror()
            || self.pending.is_some()
            || win.has_active_prompt()
        {
            return;
        }
        if !mirror.listed(&self.workspace_id, &self.data.mirrors) {
            self.removal_finished(Err(CHANGED), cx);
            return;
        }
        self.focus.focus(win, cx);
        let answer = win.prompt(
            PromptLevel::Warning,
            &mirror.question(),
            Some(&mirror.details()),
            &[
                PromptButton::Cancel("Go Back".into()),
                PromptButton::Other("Remove Files".into()),
            ],
            cx,
        );
        self.errors.remove(REMOVAL);
        let work = cx.spawn(async move |weak, cx| {
            let accepted = matches!(answer.await, Ok(1));
            let Ok(Some(client)) = weak.update(cx, |this, cx| {
                if !accepted || this.tab != Tab::Info {
                    this.loading.remove(REMOVAL);
                    cx.notify();
                    return None;
                }
                if !mirror.listed(&this.workspace_id, &this.data.mirrors) {
                    this.removal_finished(Err(CHANGED), cx);
                    return None;
                }
                Some(this.clients.workspace.clone())
            }) else {
                return;
            };
            let result = background(async move { mirror.remove(&client).await }).await;
            let _ = weak.update(cx, |this, cx| {
                let outcome = match result {
                    Ok(Outcome::Stopped) => Ok(()),
                    Ok(Outcome::Changed) => Err(CHANGED),
                    Ok(Outcome::Uncertain) => {
                        Err("Couldn’t confirm removal. Refresh to check the mirror.")
                    }
                    Err(_) => {
                        Err("Couldn’t verify the mirror. Check the connection and try again.")
                    }
                };
                this.removal_finished(outcome, cx);
            });
        });
        self.loading.insert(REMOVAL, work);
        cx.notify();
    }

    fn removal_finished(
        &mut self,
        result: std::result::Result<(), &'static str>,
        cx: &mut Context<Self>,
    ) {
        self.loading.remove(REMOVAL);
        self.loading.remove(LOADING);
        if let Err(message) = result {
            self.errors.insert(REMOVAL, message.into());
        } else {
            self.errors.remove(REMOVAL);
        }
        self.load_mirrors(cx);
        cx.notify();
    }
}
