use crate::git::Snapshot;
use anyhow::{Context, Result};
use desktop_core::Client;
use reqwest::{Method, StatusCode};
use serde::Deserialize;
use std::fmt;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Kind {
    NotGitRepository,
    NoTurnSnapshot,
    UnknownBase,
    #[default]
    #[serde(other)]
    Other,
}

#[derive(Debug, Deserialize)]
pub(super) struct Failure {
    #[serde(default, rename = "code")]
    pub kind: Kind,
    #[serde(rename = "error", alias = "message")]
    pub message: String,
}

impl From<anyhow::Error> for Failure {
    fn from(error: anyhow::Error) -> Self {
        error.downcast::<Self>().unwrap_or_else(|error| Self {
            kind: Kind::Other,
            message: error.to_string(),
        })
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for Failure {}

pub(super) async fn fetch(client: &Client, query: &str) -> Result<Snapshot> {
    let response = client
        .request(Method::GET, query)?
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|error| error.without_url())?;
    let status = response.status();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| error.without_url())?;
    decode(status, &bytes)
}

pub(super) fn decode(status: StatusCode, bytes: &[u8]) -> Result<Snapshot> {
    if !status.is_success() {
        let mut failure = serde_json::from_slice::<Failure>(bytes).unwrap_or_else(|_| Failure {
            kind: Kind::Other,
            message: status.to_string(),
        });
        failure.message = failure.message.chars().take(1024).collect();
        return Err(failure.into());
    }
    serde_json::from_slice(bytes).context("Unexpected Git comparison from Codevisor Server")
}
