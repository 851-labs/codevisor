use super::{Client, request};
use serde_json::Value;
use std::time::Duration;

const POLL_INTERVAL: Duration = Duration::from_secs(2);

pub(in crate::shell) async fn health(client: &Client) -> anyhow::Result<Value> {
    request(client.get("/v1/health")).await
}

pub(in crate::shell) fn missing(response: anyhow::Result<Value>) -> bool {
    response.is_ok_and(|body| body.get("git").and_then(Value::as_str) == Some("missing"))
}

pub(in crate::shell) async fn wait(client: &Client) -> anyhow::Result<()> {
    loop {
        tokio::time::sleep(POLL_INTERVAL).await;
        request(client.verify_connection()).await?;
        if !missing(health(client).await) {
            return Ok(());
        }
    }
}
