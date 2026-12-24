use anyhow::{Result, ensure};
use desktop_core::Client;
use ed25519_dalek::{Signer, SigningKey};
use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;
use uuid::Uuid;

const ROUTE: &str = "/v1/screen-sharing";

#[derive(Clone, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Display {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub scales: Vec<u8>,
    pub default_width: Option<u16>,
    pub default_height: Option<u16>,
}

#[derive(Clone, Deserialize)]
pub struct Unavailable {
    pub id: String,
    pub name: String,
    pub problem: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    version: u8,
    pub status: String,
    pub reason: Option<String>,
    pub message: Option<String>,
    pub holder_name: Option<String>,
    pub provider: Option<String>,
    #[serde(default)]
    pub control_lease: bool,
    pub displays: Vec<Display>,
    pub display: Option<Display>,
    pub unavailable: Option<Vec<Unavailable>>,
    #[serde(default)]
    pub engines: Vec<String>,
    #[serde(default)]
    pub abilities: Vec<String>,
    pub media: Option<Grant>,
    pub challenge: Option<Challenge>,
    pub session: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub endpoint_id: String,
    pub relay_url: Option<String>,
    pub direct_addrs: Vec<String>,
    pub token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Challenge {
    pub host_key: String,
    nonce: String,
}

#[derive(Deserialize)]
pub struct Info {
    pub id: Option<String>,
    #[serde(rename = "machineId")]
    pub machine_id: Option<String>,
    pub name: String,
    pub platform: String,
    pub kind: String,
    #[serde(default)]
    pub features: Vec<String>,
}

impl Info {
    pub fn is_local_mac(&self, base: &str) -> bool {
        self.platform == "darwin"
            && self.kind == "local"
            && Url::parse(base).is_ok_and(|url| match url.host() {
                Some(url::Host::Domain(domain)) => domain == "localhost",
                Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
                Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
                None => false,
            })
    }
}

#[derive(Clone)]
pub struct Host {
    pub preferences: Option<crate::preferences::Store>,
    pub client: Client,
    pub target: Target,
    pub identity: Identity,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Target {
    Desktop,
    Simulator(String),
    ComputerUse(Uuid),
}

impl Target {
    pub fn display_id(&self) -> Option<String> {
        match self {
            Self::Desktop => None,
            Self::Simulator(id) => Some(format!("simulator:{id}")),
            Self::ComputerUse(session) => Some(format!("computer-use:{session}")),
        }
    }

    pub fn is_desktop(&self) -> bool {
        matches!(self, Self::Desktop)
    }

    pub fn is_preview(&self) -> bool {
        matches!(self, Self::ComputerUse(_))
    }
}

#[derive(Clone)]
pub struct Identity {
    key: SigningKey,
    install: Uuid,
    pane: Uuid,
}

impl Identity {
    pub fn new(pane: &str) -> Self {
        Self {
            key: SigningKey::from_bytes(&codevisor_net::generate_secret_key()),
            install: Uuid::new_v4(),
            pane: Uuid::parse_str(pane).unwrap_or_else(|_| Uuid::new_v4()),
        }
    }

    pub fn secret(&self) -> [u8; 32] {
        self.key.to_bytes()
    }

    fn public_key(&self) -> String {
        hex::encode(self.key.verifying_key().as_bytes())
    }
}

impl Host {
    pub async fn send(&self, request: &Value) -> Result<Reply> {
        let reply: Reply = self.client.post(ROUTE, request).await?;
        ensure!(reply.version == 1, "Update Codevisor on the host machine.");
        Ok(reply)
    }

    pub async fn capabilities(&self) -> Result<Reply> {
        let mut request = self.request("capabilities", Uuid::new_v4(), None);
        request["app"] = self.app();
        self.send(&request).await
    }

    pub async fn set_scale(&self, display: &str, scale: u8) -> Result<()> {
        let mut request = self.request("setScale", Uuid::new_v4(), None);
        request["displayId"] = json!(display);
        request["scale"] = json!(scale);
        let reply = self.send(&request).await?;
        ensure!(
            reply.status == "ok",
            "{}",
            reply
                .message
                .as_deref()
                .unwrap_or("This desktop’s scale can’t be set.")
        );
        Ok(())
    }

    pub fn request(&self, operation: &str, viewer: Uuid, session: Option<&str>) -> Value {
        let mut body = json!({
            "version": 1, "operation": operation, "viewerId": viewer,
            "workspaceId": self.identity.install, "paneId": self.identity.pane
        });
        if let Some(target) = self.target.display_id() {
            body["displayId"] = json!(target);
        }
        if let Some(session) = session {
            body["session"] = json!(session);
        }
        body
    }

    fn app(&self) -> Value {
        let name = match std::env::consts::OS {
            "macos" => "Codevisor on Mac",
            "windows" => "Codevisor on Windows",
            _ => "Codevisor on Linux",
        };
        json!({"key": self.identity.public_key(), "name": name})
    }

    pub fn start(
        &self,
        viewer: Uuid,
        challenge: &Challenge,
        display: Option<&str>,
        open: bool,
    ) -> Result<Value> {
        let Challenge { host_key, nonce } = challenge;
        ensure!(
            valid_key(host_key) && valid_key(nonce),
            "Invalid challenge from the host."
        );
        let target = self.target.display_id();
        let display = target.as_deref().or(display);
        let target = display.unwrap_or_default();
        ensure!(
            !target.contains(['\r', '\n', '\x0b', '\x0c', '\u{85}', '\u{2028}', '\u{2029}']),
            "Invalid display identifier."
        );
        let intent = if open && !self.target.is_preview() {
            "open"
        } else {
            "attach"
        };
        let key = self.identity.public_key();
        let message = format!(
            "codevisor.screen-sharing.start.v1\nstart\n{host_key}\n{nonce}\n{key}\n{viewer}\n{intent}\n{target}"
        );
        let signature = self.identity.key.sign(message.as_bytes());
        let mut request = self.request("start", viewer, None);
        request["engine"] = json!("v2");
        request["chroma"] = json!("444");
        request["app"] = self.app();
        request["intent"] = json!(intent);
        request["proof"] = json!({"nonce": nonce, "signature": hex::encode(signature.to_bytes())});
        request["media"] = json!({"endpointId": key, "directAddrs": []});
        if let Some(display) = display {
            request["displayId"] = json!(display);
        }
        Ok(request)
    }
}

fn valid_key(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signature, Verifier};

    #[test]
    fn signed_simulator_start_binds_app_endpoint_host_viewer_intent_and_udid() {
        let secret = [9; 32];
        let host = Host {
            preferences: None,
            client: Client::new("http://localhost", None).unwrap(),
            identity: Identity {
                key: SigningKey::from_bytes(&secret),
                install: Uuid::nil(),
                pane: Uuid::from_u128(15),
            },
            target: Target::Simulator("4EA00110-E9FF-465A-93DF-AFCDB4BD1200".into()),
        };
        let challenge = Challenge {
            host_key: "a1".repeat(32),
            nonce: "00".repeat(32),
        };
        let request = host
            .start(Uuid::from_u128(20), &challenge, None, false)
            .unwrap();
        let endpoint = codevisor_net::endpoint_id_for(&secret);
        assert_eq!(request["chroma"], "444");
        assert_eq!(request["media"]["endpointId"], endpoint);
        assert_eq!(request["app"]["key"], endpoint);
        assert_eq!(
            request["displayId"],
            "simulator:4EA00110-E9FF-465A-93DF-AFCDB4BD1200"
        );
        let signature = hex::decode(request["proof"]["signature"].as_str().unwrap()).unwrap();
        let payload = format!(
            "codevisor.screen-sharing.start.v1\nstart\n{}\n{}\n{endpoint}\n00000000-0000-0000-0000-000000000014\nattach\nsimulator:4EA00110-E9FF-465A-93DF-AFCDB4BD1200",
            "a1".repeat(32),
            "00".repeat(32)
        );
        host.identity
            .key
            .verifying_key()
            .verify(
                payload.as_bytes(),
                &Signature::from_slice(&signature).unwrap(),
            )
            .unwrap();
        let beat = host.request("heartbeat", Uuid::from_u128(20), Some(&"21".repeat(32)));
        assert_eq!(beat["displayId"], request["displayId"]);
        assert!(beat.get("proof").is_none());
        assert_eq!(beat["session"], "21".repeat(32));
    }

    #[test]
    fn preview_keeps_the_chat_target_even_if_a_desktop_was_previously_selected() {
        let chat = Uuid::parse_str("FCD47D0B-93CE-4517-84CF-F0EA82370C34").unwrap();
        let host = Host {
            preferences: None,
            client: Client::new("https://remote.invalid", None).unwrap(),
            identity: Identity {
                key: SigningKey::from_bytes(&[7; 32]),
                install: Uuid::nil(),
                pane: chat,
            },
            target: Target::ComputerUse(chat),
        };
        let viewer = Uuid::from_u128(3);
        let challenge = Challenge {
            host_key: "a1".repeat(32),
            nonce: "02".repeat(32),
        };
        let start = host
            .start(viewer, &challenge, Some("vnc:screen"), true)
            .unwrap();
        assert_eq!(start["intent"], "attach");
        for request in [
            host.request("capabilities", viewer, None),
            start,
            host.request("heartbeat", viewer, Some(&"11".repeat(32))),
            host.request("stop", viewer, Some(&"11".repeat(32))),
        ] {
            assert_eq!(
                request["displayId"],
                "computer-use:fcd47d0b-93ce-4517-84cf-f0ea82370c34"
            );
        }
    }

    #[test]
    fn loopback_mac_is_not_a_remote_desktop() {
        let info = Info {
            id: None,
            machine_id: None,
            name: "Mac".into(),
            platform: "darwin".into(),
            kind: "local".into(),
            features: vec![],
        };
        assert!(info.is_local_mac("http://[::1]:8888"));
        assert!(info.is_local_mac("http://127.0.0.1:8888"));
        assert!(!info.is_local_mac("https://mac.local"));
    }
}
