use super::*;
use anyhow::{Context as _, ensure};
use outbox::{Outcome, Owner, Session};
use receipt::digest;
use reqwest::{StatusCode, header::AUTHORIZATION};
use tokio::sync::OnceCell;

#[derive(Deserialize)]
struct Authenticated {
    user: User,
}

#[derive(Deserialize)]
struct User {
    id: String,
}

#[derive(Deserialize)]
struct Acknowledgment {
    ok: bool,
}

pub(super) struct Delivery {
    client: CloudSession,
    origin: String,
    pub session: Session,
    account: OnceCell<String>,
}

impl Delivery {
    pub fn new(client: &CloudSession) -> Result<Self> {
        let (origin, session) = identity(client)?;
        Ok(Self {
            client: client.clone(),
            origin,
            session: Session::new(session),
            account: OnceCell::new(),
        })
    }

    pub fn matches(&self, client: &CloudSession) -> bool {
        identity(client).is_ok_and(|(_, key)| key == self.session.key)
    }

    pub fn owner(&self) -> Owner {
        match self.account.get() {
            Some(account) => Owner::Account(account.clone()),
            None => Owner::Session(self.session.key.clone()),
        }
    }

    pub fn retry(self: &Arc<Self>, outbox: Outbox) {
        let delivery = self.clone();
        desktop_core::spawn(async move {
            let _ = delivery.flush(outbox).await;
        });
    }

    async fn flush(&self, outbox: Outbox) -> Result<()> {
        if !self.session.active() {
            return Ok(());
        }
        let account = self.account.get_or_try_init(|| self.verify()).await?;
        outbox
            .flush(self.session.clone(), account.clone(), |receipt| {
                self.send(receipt)
            })
            .await
    }

    async fn verify(&self) -> Result<String> {
        let session: Authenticated = self.client.get("auth/get-session").await?;
        ensure!(!session.user.id.trim().is_empty(), "Missing Cloud user");
        Ok(digest(format!("{}|{}", self.origin, session.user.id)))
    }

    async fn send(&self, receipt: Receipt) -> Outcome {
        let request = self.client.plugin_consent_request().json(&receipt);
        let Ok(response) = request.send().await else {
            return Outcome::Retry;
        };
        let status = response.status();
        let acknowledged = status.is_success()
            && response
                .json::<Acknowledgment>()
                .await
                .is_ok_and(|reply| reply.ok);
        outcome(status, acknowledged)
    }
}

pub(super) fn outcome(status: StatusCode, acknowledged: bool) -> Outcome {
    match status {
        StatusCode::BAD_REQUEST => Outcome::Rejected,
        StatusCode::UNAUTHORIZED
        | StatusCode::FORBIDDEN
        | StatusCode::NOT_FOUND
        | StatusCode::METHOD_NOT_ALLOWED
        | StatusCode::TOO_MANY_REQUESTS
        | StatusCode::NOT_IMPLEMENTED => Outcome::Stop,
        _ if status.is_success() && acknowledged => Outcome::Delivered,
        _ => Outcome::Retry,
    }
}

fn identity(client: &CloudSession) -> Result<(String, String)> {
    let request = client.plugin_consent_request().build()?;
    let origin = request.url().origin().ascii_serialization();
    let auth = request
        .headers()
        .get(AUTHORIZATION)
        .context("Missing Cloud session")?;
    let key = digest(format!("{origin}|{}", digest(auth.as_bytes())));
    Ok((origin, key))
}
