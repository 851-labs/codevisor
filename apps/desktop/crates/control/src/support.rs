use desktop_core::{Client, ConnectionId};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};
use tokio::sync::OnceCell;

const MAX_CONNECTIONS: usize = 32;

#[derive(Default)]
pub(super) struct Cache {
    entries: Mutex<VecDeque<(ConnectionId, Arc<OnceCell<bool>>)>>,
}

impl Cache {
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    pub(super) fn supports(&self, client: &Client) -> impl Future<Output = bool> + use<> {
        let client = client.clone();
        self.resolve(client.connection_id(), async move {
            crate::transport::wait_for_development_server(&client).await;
            read_document(&client)
                .await
                .is_ok_and(|bytes| advertised(&bytes, std::env::consts::OS))
        })
    }

    fn resolve<F: Future<Output = bool>>(
        &self,
        id: ConnectionId,
        discover: F,
    ) -> impl Future<Output = bool> + use<F> {
        let decision = self.entry(id);
        async move {
            let Some(decision) = decision else {
                return false;
            };
            *decision.get_or_init(|| discover).await
        }
    }

    fn entry(&self, id: ConnectionId) -> Option<Arc<OnceCell<bool>>> {
        let mut entries = self.entries.lock().ok()?;
        if let Some((_, result)) = entries.iter().find(|(key, _)| *key == id) {
            return Some(result.clone());
        }
        if entries.len() == MAX_CONNECTIONS {
            entries.pop_front();
        }
        let result = Arc::new(OnceCell::new());
        entries.push_back((id, result.clone()));
        Some(result)
    }
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
async fn read_document(client: &Client) -> anyhow::Result<Vec<u8>> {
    const MAX_DOCUMENT: usize = 16 * 1024 * 1024;
    let mut response = client
        .request(reqwest::Method::GET, "/v1/openapi.json")?
        .timeout(std::time::Duration::from_secs(12))
        .send()
        .await?;
    anyhow::ensure!(response.status() == reqwest::StatusCode::OK);
    anyhow::ensure!(
        response
            .content_length()
            .is_none_or(|size| size <= MAX_DOCUMENT as u64)
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        anyhow::ensure!(chunk.len() <= MAX_DOCUMENT - bytes.len());
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[derive(Deserialize)]
struct Document {
    #[serde(deserialize_with = "crate::command::object")]
    paths: Option<Paths>,
}

#[derive(Deserialize)]
struct Paths {
    #[serde(rename = "/v1/clients")]
    clients: Value,
    #[serde(rename = "/v1/clients/{clientId}/socket")]
    socket: Value,
}

fn advertised(bytes: &[u8], platform: &str) -> bool {
    let mut decoder = serde_json::Deserializer::from_slice(bytes);
    let Ok(Some(Document { paths: Some(paths) })) = crate::command::object(&mut decoder) else {
        return false;
    };
    if decoder.end().is_err() || !paths.socket["get"]["responses"]["101"].is_object() {
        return false;
    }
    let listing =
        &paths.clients["get"]["responses"]["200"]["content"]["application/json"]["schema"];
    let field = &listing["items"]["properties"]["platform"];
    listing["type"] == "array"
        && listing["items"]["type"] == "object"
        && field["type"] == "string"
        && field["enum"].as_array().is_some_and(|values| {
            values.iter().all(Value::is_string) && values.iter().any(|value| value == platform)
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn document(platforms: Value) -> Value {
        let listing = json!({
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"platform": {"type": "string", "enum": platforms}}
            }
        });
        json!({"paths": {
            "/v1/clients": {"get": {"responses": {"200": {"content": {
                "application/json": {"schema": listing}
            }}}}},
            "/v1/clients/{clientId}/socket": {"get": {"responses": {
                "101": {"description": "Switching Protocols"}
            }}}
        }})
    }

    #[test]
    fn only_the_exact_desktop_platform_in_the_client_contract_enables_control() {
        let apple = document(json!(["macos", "ios"]));
        for (target, other) in [("linux", "windows"), ("windows", "linux")] {
            assert!(!advertised(&serde_json::to_vec(&apple).unwrap(), target));
            let mut updated = document(json!(["macos", "ios", target]));
            let bytes = serde_json::to_vec(&updated).unwrap();
            assert!(advertised(&bytes, target));
            assert!(!advertised(&bytes, other));
            updated["paths"]["/v1/clients/{clientId}/socket"]["get"]["responses"] = json!({});
            assert!(!advertised(&serde_json::to_vec(&updated).unwrap(), target));
        }
    }

    #[test]
    fn unknown_or_malformed_evidence_never_enables_control() {
        assert!(!advertised(b"{", "windows"));
        let valid = document(json!(["windows"]));
        let paths = &valid["paths"];
        let unnamed = json!([paths["/v1/clients"], paths["/v1/clients/{clientId}/socket"]]);
        for invalid in [json!([paths]), json!({"paths": unnamed})] {
            assert!(!advertised(
                &serde_json::to_vec(&invalid).unwrap(),
                "windows"
            ));
        }
        for values in [
            json!(null),
            json!("windows"),
            json!(["Windows", "win32", "windows-preview"]),
            json!(["windows", null]),
        ] {
            let mut schema = document(values);
            schema["info"] = json!({"platform": "windows"});
            schema["paths"]["/v1/info"] = json!({"platform": {"enum":["windows"]}});
            assert!(!advertised(
                &serde_json::to_vec(&schema).unwrap(),
                "windows"
            ));
        }
    }

    #[tokio::test]
    async fn decisions_follow_a_connection_across_desk_switches_but_never_cross_connections() {
        let cache = Cache::default();
        let server = || Client::new("http://localhost", None).unwrap();
        let first = server();
        let second = server();
        for (client, result) in [(&first, false), (&second, true)] {
            let observed = cache.resolve(client.connection_id(), std::future::ready(result));
            assert_eq!(observed.await, result);
        }
        for (client, result) in [(first.clone(), false), (second, true)] {
            let cached = cache.resolve(client.connection_id(), async {
                panic!("A cached decision must not request the schema again")
            });
            assert_eq!(cached.await, result);
        }
    }
}
