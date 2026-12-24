use crate::machine::{Link, is_local, origin_url};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use desktop_core::Client;
use serde::{Deserialize, Serialize};

pub(crate) const LOGIN: &str = "codevisor auth login --invite -";
const INVALID: &str = "Paste the one-time code from Create Invite or codevisor machines invite.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Invite {
    pub code: InviteCode,
    pub expires_at: DateTime<Utc>,
}

impl Invite {
    pub fn remaining(&self, now: DateTime<Utc>) -> Option<u64> {
        let left = (self.expires_at - now).to_std().ok()?;
        (!left.is_zero()).then(|| left.as_secs() + u64::from(left.subsec_nanos() != 0))
    }
}

#[derive(Deserialize)]
#[serde(try_from = "String")]
pub(crate) struct InviteCode {
    pub origin: String,
    pub raw: String,
}

impl TryFrom<String> for InviteCode {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let raw = value.trim();
        let mut parts = raw.split('.');
        if parts.next() != Some("cvi1") {
            return Err(INVALID);
        }
        let server = parts.next().ok_or(INVALID)?;
        let token = parts.next().ok_or(INVALID)?;
        if parts.next().is_some()
            || !(20..=200).contains(&token.len())
            || !token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err(INVALID);
        }
        let decoded = URL_SAFE_NO_PAD.decode(server).map_err(|_| INVALID)?;
        let address = std::str::from_utf8(&decoded).map_err(|_| INVALID)?;
        let cloud = origin_url(address).ok_or(INVALID)?;
        Ok(Self {
            origin: cloud.origin().ascii_serialization(),
            raw: raw.into(),
        })
    }
}

impl InviteCode {
    fn registration<'a>(&'a self, name: &'a str) -> Registration<'a> {
        Registration {
            invite_code: &self.raw,
            machine_name: name,
            managed_by: "external",
        }
    }

    pub fn warning(&self) -> Option<&'static str> {
        (self.origin.starts_with("http://") && !is_local(&self.origin))
            .then_some("This Cloud server uses unencrypted HTTP. The invite and registration could be read or changed in transit. Only continue on a trusted network.")
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Registration<'a> {
    invite_code: &'a str,
    #[serde(skip_serializing_if = "str::is_empty")]
    machine_name: &'a str,
    managed_by: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Joined {
    device_id: String,
}

pub(crate) async fn join(client: &Client, code: InviteCode, name: &str) -> Result<()> {
    let link: Link = client.get("/v1/cloud").await?;
    ensure!(!link.connected, "This machine is already connected.");
    let registration = code.registration(name);
    let joined: Joined = client.post("/v1/cloud/connect", &registration).await?;
    ensure!(
        !joined.device_id.trim().is_empty(),
        "Missing Cloud registration."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, to_value};

    #[test]
    fn registration_uses_an_invite_without_a_session_or_an_empty_machine_name() {
        let code = format!("cvi1.aHR0cHM6Ly9leGFtcGxlLmludmFsaWQ.{}", "a".repeat(20));
        let invite = InviteCode::try_from(code.clone()).unwrap();
        assert!(invite.warning().is_none());
        assert_eq!(
            to_value(invite.registration("")).unwrap(),
            json!({"inviteCode":code,"managedBy":"external"})
        );
        assert_eq!(
            to_value(invite.registration("Build")).unwrap(),
            json!({"inviteCode":code,"managedBy":"external","machineName":"Build"})
        );
    }
}
