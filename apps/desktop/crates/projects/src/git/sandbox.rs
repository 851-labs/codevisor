mod provider;
#[cfg(test)]
mod tests;
mod view;

use std::sync::Arc;

use anyhow::{Result, ensure};
use desktop_core::{Client, navigation::Machine};
use gpui::{Context, Window};
use tokio::sync::{mpsc, oneshot};

use super::{
    api::{self, AuthStatus, Flow},
    job::{self, JobTarget, Outcome, Update},
};
use crate::{
    catalog::ActiveCheckout,
    routes::{Route, Routes},
};
use provider::{Approval, GitHost, Review};
pub use view::SandboxSignIn;

pub struct SandboxGit {
    routes: Routes,
    plan: Arc<Plan>,
    profile_name: String,
    review: Review,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SandboxSignInEvent {
    Ready,
    Cancel,
}

struct Plan {
    composer: Route,
    checkout: ActiveCheckout,
    host: Route,
    git: GitHost,
}

#[derive(Debug, PartialEq, Eq)]
enum Next {
    Review(Review),
    Finish(SandboxSignInEvent),
}

const UNAVAILABLE: &str =
    "Couldn’t verify the project and sandbox host. Check the connections and try again.";

impl SandboxGit {
    pub async fn check(
        composer: (Machine, Client),
        project_id: String,
        host: (Machine, Client),
        profile_name: String,
    ) -> Result<Option<Self>> {
        Self::prepare(composer, project_id, host, profile_name)
            .await
            .map_err(|_| anyhow::anyhow!(UNAVAILABLE))
    }

    pub fn into_view(self, _window: &mut Window, cx: &mut Context<SandboxSignIn>) -> SandboxSignIn {
        SandboxSignIn::new(self, cx)
    }

    async fn prepare(
        composer: (Machine, Client),
        project_id: String,
        host: (Machine, Client),
        profile_name: String,
    ) -> Result<Option<Self>> {
        let (routes, host) = Routes::pinned_pair(composer, host)?;
        let checkout = ActiveCheckout::load(&routes.current, &project_id).await?;
        let Some(git) = checkout.git_host()?.and_then(GitHost::recognized) else {
            if !host.same(&routes.current) {
                host.verified().await?;
            }
            return Ok(None);
        };
        let plan = Arc::new(Plan {
            composer: routes.current.clone(),
            checkout,
            host,
            git,
        });
        let review = plan.git.review(plan.status().await?)?;
        Ok(review.map(|review| Self {
            routes,
            plan,
            profile_name,
            review,
        }))
    }
}

impl Plan {
    async fn verified(&self) -> Result<&Client> {
        let current = ActiveCheckout::load(&self.composer, &self.checkout.id).await?;
        ensure!(current == self.checkout, "{UNAVAILABLE}");
        if !self.host.same(&self.composer) {
            self.host.verified().await?;
        }
        self.checked()
    }

    async fn status(&self) -> Result<Option<AuthStatus>> {
        self.checked()?;
        let client = self.host.verified().await?;
        let status = api::auth_status(client, &self.git.name).await.ok();
        self.verified().await?;
        Ok(status)
    }

    async fn authorize(
        &self,
        consent: Option<Review>,
        updates: mpsc::Sender<Update>,
        mut cancel: oneshot::Receiver<()>,
    ) -> Result<Next> {
        let approval = tokio::select! {
            biased;
            _ = &mut cancel => return Ok(Next::Finish(SandboxSignInEvent::Cancel)),
            status = self.status() => self.git.approval(status?, consent)?,
        };
        match approval {
            Approval::Ready => return Ok(Next::Finish(SandboxSignInEvent::Ready)),
            Approval::Review(review) => return Ok(Next::Review(review)),
            Approval::SignIn => {}
        }

        let outcome = job::sign_in(self, &self.git.name, &updates, &mut cancel)
            .await
            .map_err(|_| anyhow::anyhow!("Git sign-in didn't finish."))?;
        match outcome {
            Outcome::SignedIn(_) => {
                let _ = updates.send(Update::Finished(Ok(outcome))).await;
            }
            Outcome::Cancelled => return Ok(Next::Finish(SandboxSignInEvent::Cancel)),
            Outcome::Cloned(_) => anyhow::bail!("Unexpected sign-in response."),
        }
        let confirmed = tokio::select! {
            biased;
            _ = cancel => return Ok(Next::Finish(SandboxSignInEvent::Cancel)),
            status = self.status() => self.git.approval(status?, None)?,
        };
        ensure!(confirmed == Approval::Ready, "Sign-in is still required.");
        Ok(Next::Finish(SandboxSignInEvent::Ready))
    }
}

impl JobTarget for Plan {
    fn checked(&self) -> Result<&Client> {
        self.composer.checked()?;
        self.host.checked()
    }

    async fn for_cancel(&self) -> Result<&Client> {
        self.verified().await
    }

    async fn for_poll(&self) -> Result<&Client> {
        self.host.verified().await?;
        self.checked()
    }

    fn validate_flow(&self, flow: &Flow) -> Result<()> {
        self.checked()?;
        self.git.validate(flow)
    }
}
