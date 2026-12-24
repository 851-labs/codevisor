use std::time::Duration;

use anyhow::{Result, bail, ensure};
use desktop_core::{Client, segment};
use futures_util::StreamExt as _;
use reqwest::Method;
use serde::Deserialize;
use serde_json::json;
use tokio::{
    sync::{mpsc, oneshot},
    time::sleep,
};

use super::{
    api::{CloneRequest, CloneResponse, Flow, Login, clone_response, verification_link},
    checkout::Destination,
    progress::Progress,
    source::{self, Review},
};
use crate::catalog::Project;

pub(super) enum Job {
    Clone(CloneRequest, Option<Box<Review>>),
    SignIn(String),
}

pub(super) enum Update {
    Progress(Progress),
    Log(String),
    Installing(bool),
    Verify { code: String, link: String },
    Finished(Result<Outcome>),
}

pub(super) enum Outcome {
    Cloned(Box<Project>),
    SignedIn(Option<String>),
    Cancelled,
}

type Updates = mpsc::Sender<Update>;
type Cancel = oneshot::Receiver<()>;

impl Job {
    pub fn start(self, target: Destination) -> (oneshot::Sender<()>, mpsc::Receiver<Update>) {
        let (stop, cancel) = oneshot::channel();
        let (updates, receiver) = mpsc::channel(32);
        desktop_core::spawn(async move {
            let result = self.run(&target, &updates, cancel).await;
            let _ = updates.send(Update::Finished(result)).await;
        });
        (stop, receiver)
    }

    async fn run(
        self,
        target: &Destination,
        updates: &Updates,
        mut cancel: Cancel,
    ) -> Result<Outcome> {
        tokio::select! {
            biased;
            _ = &mut cancel => return Ok(Outcome::Cancelled),
            verified = target.verified() => { verified?; }
        }
        if !matches!(cancel.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
            return Ok(Outcome::Cancelled);
        }
        match self {
            Self::Clone(request, review) => {
                let post = tokio::select! {
                    biased;
                    _ = &mut cancel => return Ok(Outcome::Cancelled),
                    post = source::post(target, &request, review.as_deref()) => post?,
                };
                clone(target, &request.id, post, updates, cancel).await
            }
            Self::SignIn(host) => sign_in(target, &host, updates, &mut cancel).await,
        }
    }
}

pub(super) trait JobTarget {
    fn checked(&self) -> Result<&Client>;
    async fn for_cancel(&self) -> Result<&Client>;

    async fn for_poll(&self) -> Result<&Client> {
        self.checked()
    }

    fn validate_flow(&self, _: &Flow) -> Result<()> {
        Ok(())
    }
}

impl JobTarget for Destination {
    fn checked(&self) -> Result<&Client> {
        Destination::checked(self)
    }

    async fn for_cancel(&self) -> Result<&Client> {
        self.route.verified().await?;
        self.checked()
    }
}

pub(super) async fn sign_in(
    target: &impl JobTarget,
    host: &str,
    updates: &Updates,
    cancel: &mut Cancel,
) -> Result<Outcome> {
    if !matches!(cancel.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
        return Ok(Outcome::Cancelled);
    }
    let mut flow: Flow = target
        .checked()?
        .post("/v1/git/auth/login", &json!({ "host": host }))
        .await?;
    let id = flow.id.clone();
    let path = format!("/v1/git/auth/login/{}", segment(&id));

    loop {
        ensure!(
            !matches!(id.trim(), "" | "." | "..")
                && flow.id == id
                && flow.host.eq_ignore_ascii_case(host),
            "Unexpected Git sign-in response."
        );
        target.validate_flow(&flow)?;
        let update = match flow.state {
            Login::Starting { installing } => Update::Installing(installing),
            Login::Waiting {
                user_code,
                verification_url,
            } => {
                let link = verification_link(host, &verification_url)?;
                Update::Verify {
                    code: user_code,
                    link,
                }
            }
            Login::Complete { account } => return Ok(Outcome::SignedIn(account)),
            Login::Error { message } => {
                bail!("{}", message.as_deref().unwrap_or("Sign-in didn't finish."))
            }
            Login::Cancelled => return Ok(Outcome::Cancelled),
        };
        let _ = updates.send(update).await;
        flow = tokio::select! {
            biased;
            signal = &mut *cancel => return cancel_job(target, &path, signal).await,
            next = async {
                sleep(Duration::from_secs(1)).await;
                target.for_poll().await?.get(&path).await
            } => next?,
        };
    }
}

async fn cancel_job(
    target: &impl JobTarget,
    path: &str,
    signal: Result<(), oneshot::error::RecvError>,
) -> Result<Outcome> {
    if signal.is_ok() && target.checked().is_ok() {
        target.for_cancel().await?.delete::<()>(path).await?;
    }
    Ok(Outcome::Cancelled)
}

async fn clone(
    target: &Destination,
    id: &str,
    post: reqwest::RequestBuilder,
    updates: &Updates,
    cancel: Cancel,
) -> Result<Outcome> {
    let progress = clone_to_completion(target, id, post, updates, cancel);
    let client = target.checked()?;
    tokio::pin!(progress);
    tokio::select! {
        result = &mut progress => result,
        _ = logs(client, id, updates) => progress.await,
    }
}

async fn clone_to_completion(
    target: &Destination,
    expected: &str,
    post: reqwest::RequestBuilder,
    updates: &Updates,
    mut cancel: Cancel,
) -> Result<Outcome> {
    if !matches!(cancel.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
        return Ok(Outcome::Cancelled);
    }
    target.checked()?;
    let path = format!("/v1/projects/from-git/{}", segment(expected));
    let mut response = clone_response(post).await?;

    loop {
        match response {
            CloneResponse::Complete(project) => {
                return Ok(Outcome::Cloned(Box::new(target.accept(project)?)));
            }
            CloneResponse::Pending { id, progress } => {
                ensure!(id.eq_ignore_ascii_case(expected), "Unexpected clone ID.");
                if let Some(value) = progress {
                    let _ = updates.send(Update::Progress(value)).await;
                }
            }
        }
        response = tokio::select! {
            biased;
            signal = &mut cancel => return cancel_job(target, &path, signal).await,
            next = async {
                sleep(Duration::from_millis(500)).await;
                clone_response(target.checked()?.request(Method::GET, &path)?).await
            } => next?,
        };
    }
}

async fn logs(client: &Client, id: &str, updates: &Updates) -> Result<()> {
    let mut socket = client.socket(crate::LIVE_EVENTS).await?;
    while let Some(frame) = socket.next().await {
        let frame = frame?;
        if frame.is_close() {
            break;
        }
        if let Some(line) = log_line(&frame.into_data(), id) {
            let _ = updates.try_send(Update::Log(line));
        }
    }
    Ok(())
}

fn log_line(data: &[u8], id: &str) -> Option<String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Event<'a> {
        kind: &'a str,
        subject_id: &'a str,
        #[serde(borrow)]
        payload: Log<'a>,
    }
    #[derive(Deserialize)]
    struct Log<'a> {
        state: &'a str,
        line: String,
    }

    let event: Event = serde_json::from_slice(data).ok()?;
    if event.kind != "project.setup"
        || event.payload.state != "log"
        || !event.subject_id.eq_ignore_ascii_case(id)
    {
        return None;
    }

    let line = event.payload.line;
    if line.contains("://") && line.contains('@') {
        return None;
    }
    Some(line.chars().take(1024).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::Routes;
    use futures_util::FutureExt as _;

    #[test]
    fn cancellation_wins_before_preflight_and_revoked_jobs_cannot_start() {
        let client = Client::new("https://destination.invalid", None).unwrap();
        let mut routes = Routes::new(client, Some("to".into()));
        let destination = Destination::from(routes.current.clone());
        routes.revoke();
        for cancelled in [true, false] {
            let (updates, _receiver) = mpsc::channel(1);
            let (stop, cancel) = oneshot::channel();
            if cancelled {
                stop.send(()).unwrap();
            }
            let job = Job::Clone(
                CloneRequest::new("job".into(), "git@git.example:team/site", "Site"),
                None,
            );
            let result = job
                .run(&destination, &updates, cancel)
                .now_or_never()
                .unwrap();
            if cancelled {
                assert!(matches!(result, Ok(Outcome::Cancelled)));
            } else {
                assert!(result.is_err());
            }
        }
    }

    #[test]
    fn setup_logs_are_scoped_to_the_requested_clone_and_hide_credential_urls() {
        let event = |kind, id, line| {
            serde_json::to_vec(&json!({
                "kind":kind, "subjectId":id, "payload":{"state":"log", "line":line}
            }))
            .unwrap()
        };
        let log = event("project.setup", "CLONE", "Cloning submodules");
        assert_eq!(
            log_line(&log, "clone").as_deref(),
            Some("Cloning submodules")
        );
        assert_eq!(log_line(&log, "other"), None);
        assert_eq!(
            log_line(&event("worktree.setup", "clone", "linked"), "clone"),
            None
        );
        assert_eq!(
            log_line(
                &event("project.setup", "clone", "https://user:token@host/repo"),
                "clone"
            ),
            None
        );
    }
}
