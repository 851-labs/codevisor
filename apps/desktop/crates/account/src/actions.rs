use super::*;

impl AccountPane {
    pub(super) fn home(&mut self) {
        self.page = Page::Home;
        self.error = None;
        self.job = None;
        self.browser = None;
    }
    pub(super) fn fail(&mut self, error: Problem, cx: &mut Context<Self>) {
        if error == Problem::Expired && self.session.is_some() {
            self.sign_out(false, cx)
        }
        self.error = Some(error);
    }
    pub(super) fn sign_out(&mut self, manual: bool, cx: &mut Context<Self>) {
        #[cfg(feature = "relay")]
        self.close_remotes(cx);
        let Some(session) = self.session.take() else {
            return;
        };
        self.committing = false;
        self.home();
        if manual {
            self.approval = None
        }
        cx.emit(AccountEvent::SignedOut);
        if manual
            && let Some(machine) = session.local_machine.filter(|machine| machine.managed)
            && let (Some(local), Some(cloud)) = (self.local.clone(), self.cloud.clone())
        {
            self.committing = true;
            self.run(
                cx,
                async move {
                    local
                        .deregister(&cloud, &session.token, &machine.id)
                        .await
                        .map_err(|_| {
                            Problem::Message(
                                "Signed out, but this machine couldn't disconnect from Cloud.",
                            )
                        })
                },
                |p, result, _| p.error = result.err(),
            );
        }
        cx.notify();
    }
    pub(super) fn credentials(&self) -> Option<(Cloud, Token)> {
        Some((self.cloud.clone()?, self.session.as_ref()?.token.clone()))
    }
    pub(super) fn accounts(&mut self, cx: &mut Context<Self>) {
        let Some((cloud, t)) = self.credentials() else {
            return;
        };
        self.page = Page::Accounts(None);
        self.run(
            cx,
            async move { cloud.linked(&t).await },
            |p, r, cx| match r {
                Ok(list) => p.page = Page::Accounts(Some(list)),
                Err(e) => p.fail(e, cx),
            },
        );
    }
    pub(super) fn agents(&mut self, cx: &mut Context<Self>) {
        let Some((cloud, t)) = self.credentials() else {
            return;
        };
        self.page = Page::Agents(None);
        self.run(
            cx,
            async move { cloud.agents(&t).await },
            |p, r, cx| match r {
                Ok(list) => p.page = Page::Agents(Some(list)),
                Err(e) => p.fail(e, cx),
            },
        );
    }
    pub(super) fn confirm(&mut self, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let Some((cloud, t)) = self.credentials() else {
            return;
        };
        match &self.page {
            Page::Delete => {
                self.committing = true;
                self.run(
                    cx,
                    async move { cloud.delete_account(&t).await },
                    |p, r, cx| match r {
                        Ok(()) => p.sign_out(true, cx),
                        Err(e) => p.fail(e, cx),
                    },
                );
            }
            Page::Disconnect(agent) => {
                let id = agent.client_id.clone();
                self.committing = true;
                self.run(
                    cx,
                    async move { cloud.remove("connected-agents", &id, &t).await },
                    |p, r, cx| match r {
                        Ok(()) => p.agents(cx),
                        Err(e) => p.fail(e, cx),
                    },
                );
            }
            _ => {}
        }
    }
    pub(super) fn review(&mut self, link: DeviceLink, cx: &mut Context<Self>) {
        self.page = Page::Home;
        self.approval = Some(if self.origin.as_ref().ok() == Some(&link.origin) {
            Approval::Review(link)
        } else {
            Approval::Mismatch
        });
        cx.notify();
    }
    pub(super) fn decide(&mut self, decision: Decision, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let Some((cloud, t)) = self.credentials() else {
            return;
        };
        let link = match &self.approval {
            Some(Approval::Review(link)) => link.clone(),
            Some(Approval::Failed(link, prev, e)) if decision == *prev && e.retryable() => {
                link.clone()
            }
            _ => return,
        };
        self.committing = true;
        self.run(
            cx,
            link.clone().respond(cloud, t, decision),
            move |p, r, cx| {
                p.approval = Some(match r {
                    Ok(()) => Approval::Finished(decision),
                    Err(Problem::Expired) => {
                        p.fail(Problem::Expired, cx);
                        Approval::Review(link)
                    }
                    Err(e) => Approval::Failed(link, decision, e),
                });
            },
        );
    }
    pub(super) fn back(&mut self, cx: &mut Context<Self>) {
        if self.committing {
            return;
        }
        if self.browser.take().is_some() {
            self.error = None
        } else if matches!(self.page, Page::Disconnect(_)) {
            self.agents(cx)
        } else if !matches!(self.page, Page::Home) || self.approval.take().is_some() {
            self.home();
        } else {
            if self.cloud.is_some() {
                self.home();
            }
            cx.emit(AccountEvent::Close)
        }
        cx.notify()
    }
}
