use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use url::{Host, Url};

#[derive(Deserialize)]
pub(crate) struct Roster {
    pub machines: Vec<Machine>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Machine {
    pub id: String,
    pub name: String,
    pub os: Option<String>,
    pub online: bool,
    pub is_current: bool,
    pub last_seen: Option<String>,
    pub added_by: Option<String>,
    pub ephemeral: Option<SandboxOrigin>,
}

#[derive(Deserialize)]
pub(crate) struct SandboxOrigin {
    pub provider: String,
}

impl Machine {
    pub fn can_disconnect(&self) -> bool {
        !self.is_current && self.ephemeral.is_none()
    }

    pub fn status(&self, local: bool, now: DateTime<Utc>) -> String {
        if !self.online {
            return last_seen(self.last_seen.as_deref(), now).unwrap_or_else(|| "Offline".into());
        }
        match (self.is_current, local, self.os.as_deref()) {
            (true, true, Some("darwin" | "macOS")) => "This Mac",
            (true, true, _) => "This computer",
            _ => "Connected",
        }
        .into()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ServerInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub platform: String,
    pub arch: Option<String>,
    pub icon: Option<String>,
    pub cloud_device_id: Option<String>,
    #[serde(default)]
    pub features: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct Link {
    pub connected: bool,
    pub state: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct NetworkAccess {
    pub permission: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PathPolicy {
    pub path_policy: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Stats {
    pub uptime_seconds: f64,
    pub cpu: Processor,
    pub gpu: Option<Processor>,
    pub memory: Storage,
    pub disk: Option<Storage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Processor {
    pub model: Option<String>,
    pub cores: Option<u32>,
    pub used_percent: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Storage {
    pub used_bytes: f64,
    pub total_bytes: f64,
}

impl Processor {
    pub fn summary(&self) -> String {
        let mut parts = Vec::new();
        if let Some(model) = &self.model {
            parts.push(model.to_owned());
        }
        if let Some(cores) = self.cores {
            parts.push(format!("{cores} cores"));
        }
        if let Some(used) = self.used_percent {
            parts.push(format!("{used:.0}% in use"));
        }
        parts.join(" · ")
    }
}

impl Storage {
    pub fn summary(&self) -> String {
        const GIB: f64 = 1_073_741_824.0;
        format!(
            "{:.1} of {:.1} GB in use",
            self.used_bytes / GIB,
            self.total_bytes / GIB
        )
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Roles {
    pub machine_id: Option<String>,
    pub roles: Vec<LocalRole>,
    #[serde(default)]
    pub cloud: Vec<CloudRole>,
    pub cloud_error: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct LocalRole {
    pub role: String,
    pub version: u64,
    pub held: bool,
    pub holder: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudRole {
    pub role: String,
    pub version: u64,
    pub holder: Option<String>,
    pub lease_expires_at: Option<String>,
    #[serde(default)]
    pub handing_off: bool,
    pub candidates: Vec<Candidate>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Candidate {
    pub device_id: String,
    pub name: Option<String>,
    pub availability: String,
    pub online: bool,
    pub rank: Option<u32>,
    pub recent_drops: u32,
}

impl Roles {
    pub fn holder(&self, id: Option<&str>) -> String {
        let Some(id) = id else {
            return "Unassigned".into();
        };
        if Some(id) == self.machine_id.as_deref() {
            return "This machine".into();
        }
        self.cloud
            .iter()
            .flat_map(|role| &role.candidates)
            .find(|c| c.device_id == id)
            .and_then(|c| c.name.clone())
            .unwrap_or_else(|| id.into())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Invite {
    pub code: String,
    pub expires_at: DateTime<Utc>,
}

#[derive(Deserialize)]
pub(crate) struct Added {
    pub machine: Machine,
    pub desktop: Option<String>,
}

impl Added {
    pub fn message(&self) -> String {
        let desktop = match self.desktop.as_deref() {
            Some("ready") => " Its desktop is running.",
            Some("not-set-up") => " Its desktop wasn’t set up. Open Desktop to try again.",
            _ => "",
        };
        format!("Added {} to your account.{desktop}", self.machine.name)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Enrollment {
    pub ssh: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ssh_port: Option<u16>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub desktop: bool,
}

impl Enrollment {
    pub fn new(ssh: &str, name: &str, port: &str, desktop: bool) -> Result<Self, &'static str> {
        let ssh = ssh.trim();
        if ssh.is_empty()
            || ssh.encode_utf16().count() > 255
            || ssh.starts_with('-')
            || ssh.contains(char::is_whitespace)
            || ssh.contains(char::is_control)
            || ssh.contains("://")
            || ssh.split_once('@').is_some_and(|(user, host)| {
                user.is_empty() || user.contains(':') || host.is_empty() || host.contains('@')
            })
        {
            return Err("Enter a destination like user@host or an SSH host alias.");
        }
        let name = name.trim();
        if name.encode_utf16().count() > 120 {
            return Err("Use up to 120 characters for the machine name.");
        }
        let ssh_port = match port.trim() {
            "" => None,
            raw => Some(
                raw.parse::<u16>()
                    .ok()
                    .filter(|p| *p > 0)
                    .ok_or("Use an SSH port from 1 to 65535.")?,
            ),
        };
        Ok(Self {
            ssh: ssh.into(),
            name: (!name.is_empty()).then(|| name.into()),
            ssh_port,
            desktop,
        })
    }

    // The server's installer can run for much longer than a normal API request.
    pub fn timeout(&self) -> Duration {
        Duration::from_secs(if self.desktop { 28 * 60 } else { 11 * 60 })
    }
}

pub(crate) fn is_local(origin: &str) -> bool {
    let Ok(url) = Url::parse(origin) else {
        return false;
    };
    match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(addr)) => addr.is_loopback(),
        Some(Host::Ipv6(addr)) => addr.is_loopback(),
        None => false,
    }
}

pub(crate) fn date(value: &str) -> String {
    DateTime::parse_from_rfc3339(value)
        .map(|v| {
            v.with_timezone(&Local)
                .format("%b %-d, %Y at %H:%M")
                .to_string()
        })
        .unwrap_or_else(|_| value.into())
}

fn last_seen(value: Option<&str>, now: DateTime<Utc>) -> Option<String> {
    let seen = DateTime::parse_from_rfc3339(value?).ok()?;
    let seconds = now.signed_duration_since(seen).num_seconds();
    for (unit, interval) in [
        ("year", 365 * 86400),
        ("month", 30 * 86400),
        ("week", 7 * 86400),
        ("day", 86400),
        ("hour", 3600),
        ("minute", 60),
    ] {
        let count = seconds / interval;
        if count >= 1 {
            let suffix = if count == 1 { "" } else { "s" };
            return Some(format!("Last seen {count} {unit}{suffix} ago"));
        }
    }
    Some("Last seen just now".into())
}
