use crate::identity::Identity;
#[cfg(feature = "relay")]
use crate::roster::Roster;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use uuid::Uuid;

pub fn identity() -> Identity {
    Identity::from_secret(Uuid::nil(), "Test Desktop".to_owned(), &[11; 32]).unwrap()
}

pub fn machine(id: &str, key: u8) -> Value {
    json!({
        "deviceId":id,
        "name": format!("Machine {id}"),
        "serverId":format!("server-{id}"),
        "publicKey":URL_SAFE_NO_PAD.encode([key;32]),
        "online":true,
        "lastSeenAt":"2026-01-01T00:00:00Z",
        "tunnel":{
            "endpointId":"a".repeat(64),
            "relayUrl":"https://relay.example/",
            "directAddrs":["192.0.2.4:4321"]
        }
    })
}

#[cfg(feature = "relay")]
pub fn roster(machines: Value) -> Roster {
    serde_json::from_value(machines).unwrap()
}
