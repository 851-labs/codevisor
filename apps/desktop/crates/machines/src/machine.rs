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
#[serde(rename_all = "camelCase")]
pub(crate) struct SandboxOrigin {
    pub provider: String,
    pub owner_device_id: Option<String>,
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
            (true, false, _) => "Connected",
            (false, _, _) => "Online",
        }
        .into()
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ServerInfo {
    #[serde(skip)]
    pub runner_sandbox: Option<String>,
    pub id: String,
    pub machine_id: Option<String>,
    pub name: String,
    pub version: String,
    pub platform: String,
    pub arch: Option<String>,
    pub icon: Option<String>,
    pub cloud_device_id: Option<String>,
    #[serde(default)]
    pub features: Vec<String>,
}

impl ServerInfo {
    pub async fn load(client: &desktop_core::Client) -> anyhow::Result<Self> {
        let Some(device) = client.runner_device() else {
            return client.get("/v1/info").await;
        };
        let machine = client.identify(Some(device)).await?;
        let sandbox_id = client
            .runner_sandbox_id()
            .filter(|id| crate::sandbox::valid_id(id))
            .map(str::to_owned)
            .ok_or_else(|| anyhow::anyhow!("The sandbox connection changed."))?;
        Ok(Self {
            runner_sandbox: Some(sandbox_id),
            id: machine.id,
            machine_id: machine.machine_id,
            name: machine.name,
            version: machine.version,
            platform: machine.platform,
            arch: None,
            icon: None,
            cloud_device_id: Some(device.to_owned()),
            features: machine.features,
        })
    }

    pub fn current(&self) -> Machine {
        Machine {
            id: self.id.clone(),
            name: self.name.clone(),
            os: Some(self.platform.clone()),
            online: true,
            is_current: true,
            last_seen: None,
            added_by: None,
            ephemeral: None,
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct Link {
    pub connected: bool,
    pub state: Option<String>,
}

impl Link {
    pub fn status(&self) -> &'static str {
        match self.state.as_deref() {
            Some("connecting") => "Connecting…",
            Some("reconnecting") => "Reconnecting…",
            Some("revoked") => "Access revoked",
            Some("stopped") => "Disconnected",
            Some("unsupported-protocol") => "Update needed",
            _ if self.connected => "Connected",
            _ => "Disconnected",
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct NetworkAccess {
    pub permission: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PathPolicy {
    #[serde(default)]
    path_policy: TunnelPolicy,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
enum TunnelPolicy {
    #[default]
    #[serde(skip)]
    Pending,
    Auto,
    RelayOnly,
    DirectOnly,
}

impl PathPolicy {
    pub(crate) fn accepts(&self, allowed: bool) -> bool {
        match self.path_policy {
            TunnelPolicy::Pending => true,
            TunnelPolicy::Auto | TunnelPolicy::DirectOnly => allowed,
            TunnelPolicy::RelayOnly => !allowed,
        }
    }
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
    pub online_since: Option<String>,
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
pub(crate) struct Added {
    pub machine: Machine,
    pub desktop: Option<String>,
}

impl Added {
    pub fn message(&self) -> String {
        let desktop = match self.desktop.as_deref() {
            Some("ready") => " Its desktop is running.",
            Some("not-set-up") => {
                " Its desktop wasn’t set up. Connect to the machine to finish setup."
            }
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

    pub fn timeout(&self) -> Duration {
        let install = if self.desktop { 25 } else { 10 };
        let registration = 1;
        let overhead = 2;
        Duration::from_secs((install + registration + overhead) * 60)
    }

    pub fn destination(&self) -> String {
        match self.ssh_port {
            Some(port) => format!("{} on port {port}", self.ssh),
            None => self.ssh.clone(),
        }
    }
}

pub(crate) fn origin_url(raw: &str) -> Option<Url> {
    let raw = raw.trim();
    let (_, address) = raw.split_once("://")?;
    let authority = address.strip_suffix('/').unwrap_or(address);
    if authority.is_empty()
        || authority.contains(['/', '\\', '?', '#', '@'])
        || raw.contains(char::is_whitespace)
        || raw.contains(char::is_control)
    {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.path() == "/"
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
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
