use super::super::Skills;
use super::plan::{Catalog, Document, Missing, Plan};
use crate::routes::Host;
use anyhow::{Result, ensure};
use desktop_core::Client;
use reqwest::{Method, RequestBuilder};
use serde::{Deserialize, de::DeserializeOwned};
use std::collections::BTreeSet;

pub(super) const LEDGER: &str = "/v1/sync/codevisor-skills";
const RECONCILE: &str = "/v1/sync/skills/reconcile";
const MAX_JSON: usize = 8 * 1024 * 1024;
const MAX_ARCHIVE: usize = 32 * 1024 * 1024;

#[derive(Deserialize)]
struct Status {
    #[serde(rename = "missingBlobs")]
    missing: Vec<Missing>,
}

#[derive(Deserialize)]
struct Receipt {
    stored: bool,
}

#[derive(Clone)]
pub(super) struct Pair(pub [Host; 2]);

#[derive(Clone)]
pub(super) struct Review {
    pub pair: Pair,
    pub plan: Plan,
}

pub(super) enum Outcome {
    Complete,
    Changed,
    Missing,
}

impl Pair {
    pub fn available(&self, client: &Client) -> bool {
        let [local, peer] = &self.0;
        local.current()
            && !peer.current()
            && local.id != peer.id
            && self
                .0
                .iter()
                .all(|h| h.connected() && h.belongs_to(client.connection_id()))
    }

    async fn clients(&self) -> Result<[Client; 2]> {
        let [local, peer] = &self.0;
        let (roster, other) = peer.recheck().await?;
        let (home, _) = local.verify(&roster).await?;
        ensure!(
            self.available(&home) && home.connection_id() != other.client.connection_id(),
            "Machine disconnected"
        );
        let clients = [home, other.client];
        for (host, client) in self.0.iter().zip(&clients) {
            ensure!(
                client.verified_server_id() == Some(&host.id)
                    && !client.is_runner()
                    && roster
                        .machines()
                        .any(|m| m.id == host.id && m.name == host.name),
                "Machine changed"
            );
        }
        self.verify(&clients).await?;
        Ok(clients)
    }

    async fn verify(&self, clients: &[Client; 2]) -> Result<()> {
        ensure!(self.available(&clients[0]), "Machine disconnected");
        tokio::try_join!(
            clients[0].verify_connection(),
            clients[1].verify_connection()
        )?;
        ensure!(self.available(&clients[0]), "Machine disconnected");
        Ok(())
    }

    pub async fn review(self) -> Result<Review> {
        let clients = self.clients().await?;
        let plan = Plan::new(read_both(&clients).await?)?;
        ensure!(self.available(&clients[0]), "Machine disconnected");
        Ok(Review { pair: self, plan })
    }

    pub async fn sync(self) -> Result<Outcome> {
        let clients = self.clients().await?;
        let plan = Plan::new(read_both(&clients).await?)?;
        Review { pair: self, plan }.sync(clients).await
    }
}

impl Review {
    pub async fn apply(self) -> Result<Outcome> {
        let clients = self.pair.clients().await?;
        if self.plan != Plan::new(read_both(&clients).await?)? {
            return Ok(Outcome::Changed);
        }
        self.sync(clients).await
    }

    async fn sync(self, clients: [Client; 2]) -> Result<Outcome> {
        if self.plan.needs_publication() {
            for side in 0..2 {
                self.reconcile(&clients, side).await?;
            }
            return Ok(Outcome::Changed);
        }
        if !self.plan.shareable() {
            return Ok(Outcome::Missing);
        }
        for (side, client) in clients.iter().enumerate() {
            let entries = self.plan.delta(side);
            if !entries.is_empty() {
                let body = serde_json::to_vec(&serde_json::json!({"entries":entries}))?;
                ensure!(body.len() <= MAX_JSON, "Skill list too large");
                self.pair.verify(&clients).await?;
                let merged: Document = json(
                    client
                        .request(Method::PUT, LEDGER)?
                        .header("content-type", "application/json")
                        .body(body),
                )
                .await?;
                if merged.validated()? != self.plan.merged {
                    return Ok(Outcome::Changed);
                }
            }
        }
        let statuses = [
            self.reconcile(&clients, 0).await?,
            self.reconcile(&clients, 1).await?,
        ];
        let observed = read_both(&clients).await?;
        if !self.plan.agrees(&observed) {
            return Ok(Outcome::Changed);
        }
        if statuses.iter().all(|s| s.missing.is_empty()) {
            return self.finished(&clients, &observed);
        }

        let current = Plan::new(observed)?;
        let mut copies: [BTreeSet<String>; 2] = Default::default();
        for (side, status) in statuses.iter().enumerate() {
            let Ok(hashes) = self.plan.transfers(side, &status.missing) else {
                return Ok(Outcome::Missing);
            };
            if current.transfers(side, &status.missing).is_err() {
                return Ok(Outcome::Missing);
            }
            copies[side] = hashes;
        }
        for (side, batch) in copies.into_iter().enumerate() {
            if batch.is_empty() {
                continue;
            }
            for hash in batch {
                self.copy(&clients, side, &hash).await?;
            }
            if !self.reconcile(&clients, side).await?.missing.is_empty() {
                return Ok(Outcome::Missing);
            }
        }
        self.finished(&clients, &read_both(&clients).await?)
    }

    async fn reconcile(&self, clients: &[Client; 2], side: usize) -> Result<Status> {
        self.pair.verify(clients).await?;
        json(clients[side].request(Method::POST, RECONCILE)?).await
    }

    async fn copy(&self, clients: &[Client; 2], side: usize, hash: &str) -> Result<()> {
        let path = format!("/v1/sync/blobs/{hash}");
        self.pair.verify(clients).await?;
        let archive = bytes(clients[1 - side].request(Method::GET, &path)?, MAX_ARCHIVE).await?;
        ensure!(
            archive.starts_with(&[0x1f, 0x8b, 8]),
            "Expected a skill archive"
        );
        self.pair.verify(clients).await?;
        let stored: Receipt = json(
            clients[side]
                .request(Method::PUT, &path)?
                .header("content-type", "application/gzip")
                .body(archive),
        )
        .await?;
        ensure!(stored.stored, "Skill archive was not saved");
        Ok(())
    }

    fn finished(&self, clients: &[Client; 2], observed: &[Catalog; 2]) -> Result<Outcome> {
        ensure!(self.pair.available(&clients[0]), "Machine disconnected");
        Ok(if self.plan.settled(observed) {
            Outcome::Complete
        } else {
            Outcome::Changed
        })
    }
}

async fn read_both(clients: &[Client; 2]) -> Result<[Catalog; 2]> {
    let (home, other) = tokio::try_join!(read(&clients[0]), read(&clients[1]))?;
    Ok([home, other])
}

async fn read(client: &Client) -> Result<Catalog> {
    let (records, skills) = tokio::try_join!(
        json::<Document>(client.request(Method::GET, LEDGER)?),
        json::<Skills>(client.request(Method::GET, "/v1/skills")?),
    )?;
    Catalog::new(records, skills)
}

async fn json<T: DeserializeOwned>(request: RequestBuilder) -> Result<T> {
    Ok(serde_json::from_slice(
        &bytes(request.header("accept", "application/json"), MAX_JSON).await?,
    )?)
}

async fn bytes(request: RequestBuilder, limit: usize) -> Result<Vec<u8>> {
    let mut response = request.send().await.map_err(|e| e.without_url())?;
    ensure!(response.status().is_success(), "Skill request failed");
    ensure!(
        response
            .content_length()
            .is_none_or(|len| len <= limit as u64),
        "Skill transfer too large"
    );
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            chunk.len() <= limit - data.len(),
            "Skill transfer too large"
        );
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}
