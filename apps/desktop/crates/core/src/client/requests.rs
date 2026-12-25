use super::{Client, Method, RequestBuilder, Result, Serialize};
use anyhow::ensure;

const SESSION_BODY_LIMIT: usize = 2_000_000;

fn validate_length(encoded: usize, overhead: usize) -> Result<()> {
    ensure!(
        encoded.saturating_add(overhead) <= SESSION_BODY_LIMIT,
        "This message exceeds the sandbox’s 2 MB limit. Shorten it and try again."
    );
    Ok(())
}

impl Client {
    pub async fn patch_no_content(&self, path: &str, body: &impl Serialize) -> Result<()> {
        let response = self
            .json_request(Method::PATCH, path, body)?
            .send()
            .await
            .map_err(|e| e.without_url())?;
        let response = super::checked(response).await?;
        ensure!(
            response.status() == reqwest::StatusCode::NO_CONTENT,
            "The machine didn’t confirm the change. Refresh to check its status."
        );
        Ok(())
    }

    pub fn validate_runner_prompt(&self, body: &impl Serialize) -> Result<()> {
        validate_length(serde_json::to_vec(&self.prompt(body))?.len(), 0)
    }

    pub fn validate_offline_runner_prompt(body: &impl Serialize) -> Result<()> {
        let window = uuid::Uuid::nil().to_string();
        let request = Self::prompt_with_window(body, Some(&window));
        validate_length(serde_json::to_vec(&request)?.len(), 0)
    }

    pub(super) fn json_request(
        &self,
        method: Method,
        path: &str,
        body: &(impl Serialize + ?Sized),
    ) -> Result<RequestBuilder> {
        let request = self.request(method.clone(), path)?;
        if !self.is_runner() || !path.starts_with("/v1/sessions/") {
            return Ok(request.json(body));
        }
        let data = serde_json::to_vec(body)?;
        let extra = if method == Method::PATCH {
            queue_envelope_size(path)
        } else {
            0
        };
        validate_length(data.len(), extra)?;
        Ok(request
            .header("content-type", "application/json")
            .body(data))
    }
}

fn queue_envelope_size(path: &str) -> usize {
    if let Some((_, id)) = path.rsplit_once("/queue/") {
        r#","action":"edit","id":"""#.len() + id.len()
    } else if path.ends_with("/queue") {
        r#","action":"reorder""#.len()
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn runner() -> Client {
        let mut client = Client::remote("http://127.0.0.1:31415", "relay".into()).unwrap();
        client.bind_cloud_sandbox("device", "box").unwrap();
        client.confirm_identity(Some("device"), json!({
            "id":"device", "cloudDeviceId":"device", "version":"1", "name":"Linux",
            "platform":"linux", "kind":"remote",
            "features":["canonical-chat-v1","session-event-stream-v1","transcript-pagination-v1"]
        })).unwrap();
        client
    }

    #[test]
    fn multi_byte_text_and_json_escapes_count_against_the_runner_body_limit() {
        let client = runner();
        let url = "/v1/sessions/chat/prompt";
        let overhead = serde_json::to_vec(&json!({"text":""})).unwrap().len();
        let mut text = "界".repeat((SESSION_BODY_LIMIT - overhead - 1) / 3);
        text.push_str(&"a".repeat(SESSION_BODY_LIMIT - overhead - text.len()));
        let body = json!({"text":text});
        let request = client
            .json_request(Method::POST, url, &body)
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            request.body().unwrap().as_bytes().unwrap().len(),
            SESSION_BODY_LIMIT
        );
        text.pop();
        text.push('"');
        let too_large = json!({"text":text});
        assert!(client.json_request(Method::POST, url, &too_large).is_err());
        assert!(
            client
                .json_request(Method::POST, "/v1/fs/document", &too_large)
                .is_ok()
        );
        let server = Client::new("http://127.0.0.1:31415", None).unwrap();
        assert!(server.json_request(Method::POST, url, &too_large).is_ok());
    }

    #[test]
    fn queue_mutations_include_the_fields_added_by_the_runner() {
        let bytes = |v| serde_json::to_vec(&v).unwrap().len();
        assert_eq!(
            queue_envelope_size("/v1/sessions/chat/queue/message"),
            bytes(json!({"action":"edit","id":"message","text":"x"})) - bytes(json!({"text":"x"}))
        );
        assert_eq!(
            queue_envelope_size("/v1/sessions/chat/queue"),
            bytes(json!({"queueItemIds":["a","b"],"action":"reorder"}))
                - bytes(json!({"queueItemIds":["a","b"]}))
        );
    }
}
