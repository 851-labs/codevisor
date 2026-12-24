use super::*;
use serde::Serialize;
use sha2::{Digest, Sha256};

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::plugins) struct Receipt {
    pub(super) plugin_id: String,
    pub(super) consent_key: String,
    notice_version: u8,
    metadata: Metadata,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::plugins) struct Metadata {
    pub name: String,
    pub publisher: String,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub age_rating: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<lists::Counts>,
}

impl Receipt {
    pub fn new(plugin_id: &str, revision: &str, metadata: Metadata) -> Self {
        let input = format!("{plugin_id}|{revision}");
        Self {
            plugin_id: plugin_id.to_owned(),
            consent_key: digest(input),
            notice_version: 1,
            metadata,
        }
    }

    pub fn http(name: &str, host: &str) -> Self {
        Self::custom(name, host, host)
    }

    pub fn command(name: &str, command: &str, args: &[String]) -> Result<Self> {
        let identity = command_identity(command, args)?;
        Ok(Self::custom(name, &identity, mcp::program(command)))
    }

    fn custom(name: &str, identity: &str, publisher: &str) -> Self {
        let metadata = Metadata {
            name: name.into(),
            publisher: publisher.to_lowercase(),
            version: "custom".into(),
            description: None,
            age_rating: None,
            capabilities: None,
        };
        Self::new(&format!("custom:{identity}"), identity, metadata)
    }
}

fn command_identity(command: &str, args: &[String]) -> Result<String> {
    let simple = args.is_empty()
        && command.len() <= 120
        && command
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c));
    if simple {
        return Ok(command.to_owned());
    }
    let line = serde_json::to_vec(&(command, args))?;
    Ok(format!("stdio:{}", digest(&line)))
}

pub(super) fn digest(input: impl AsRef<[u8]>) -> String {
    use std::fmt::Write as _;
    let mut value = String::with_capacity(64);
    for byte in Sha256::digest(input) {
        write!(value, "{byte:02x}").unwrap();
    }
    value
}
