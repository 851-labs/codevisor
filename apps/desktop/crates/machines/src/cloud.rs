use crate::{
    api::path_id,
    machine::{Machine, SandboxOrigin, ServerInfo, is_local, origin_url},
};
use anyhow::{Result, ensure};
use desktop_core::checked;
use reqwest::{Method, RequestBuilder, header::HeaderValue};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;

#[derive(Clone)]
pub struct CloudSession {
    pub(crate) scope: Arc<()>,
    origin: String,
    authorization: HeaderValue,
    http: reqwest::Client,
}

impl CloudSession {
    pub fn new(origin: &str, token: &str) -> Result<Self> {
        let url = origin_url(origin).ok_or_else(|| anyhow::anyhow!("Invalid Cloud address."))?;
        let origin = url.origin().ascii_serialization();
        ensure!(
            url.scheme() == "https" || is_local(&origin),
            "Use an HTTPS Cloud origin or a loopback development origin."
        );
        ensure!(!token.trim().is_empty(), "A Cloud session is required.");
        let mut authorization = HeaderValue::from_str(&format!("Bearer {}", token.trim()))?;
        authorization.set_sensitive(true);
        let builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30));
        let builder = if is_local(&origin) {
            builder.no_proxy()
        } else {
            builder
        };
        Ok(Self {
            scope: Arc::new(()),
            origin,
            authorization,
            http: builder.build()?,
        })
    }

    pub fn same_session(&self, other: &Self) -> bool {
        self.origin == other.origin && self.authorization == other.authorization
    }

    pub fn same_login(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.scope, &other.scope)
    }

    pub(crate) fn request(&self, method: Method, path: &str) -> RequestBuilder {
        self.http
            .request(method, format!("{}/api/{path}", self.origin))
            .header(reqwest::header::AUTHORIZATION, self.authorization.clone())
    }

    pub(crate) async fn machines(&self) -> Result<Presence> {
        let response = self.request(Method::GET, "machines").send().await?;
        let presence: Presence = checked(response).await?.json().await?;
        presence.validate()?;
        Ok(presence)
    }

    pub(crate) async fn remove(&self, device_id: &str) -> Result<()> {
        let response = self
            .request(Method::DELETE, &format!("machines/{}", path_id(device_id)?))
            .send()
            .await?;
        acknowledged(response).await
    }

    pub(crate) async fn rename(&self, id: &str, name: &str, icon: Option<&str>) -> Result<()> {
        #[derive(Serialize)]
        struct Update<'a> {
            name: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            icon: Option<&'a str>,
        }
        let update = Update { name, icon };
        let response = self
            .request(Method::PATCH, &format!("machines/{}", path_id(id)?))
            .json(&update)
            .send()
            .await?;
        acknowledged(response).await
    }

    pub(crate) async fn consent(&self, agree: Option<u32>) -> Result<Consent> {
        let request = match agree {
            Some(version) => {
                ensure!(
                    version == Consent::VERSION,
                    "Update Codevisor to read the latest sandbox statement."
                );
                self.request(Method::PUT, "sandbox-consent")
                    .json(&serde_json::json!({"statementVersion": version}))
            }
            None => self.request(Method::GET, "sandbox-consent"),
        };
        let consent: Consent = checked(request.send().await?).await?.json().await?;
        if let Some(version) = agree {
            ensure!(
                consent.agreed && consent.statement_version == version,
                "Cloud didn’t confirm consent to the reviewed statement."
            );
        }
        Ok(consent)
    }
}

async fn acknowledged(response: reqwest::Response) -> Result<()> {
    #[derive(Deserialize)]
    struct Updated {
        ok: bool,
    }
    ensure!(
        checked(response).await?.json::<Updated>().await?.ok,
        "Cloud didn’t confirm the change."
    );
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Consent {
    pub agreed: bool,
    pub statement_version: u32,
}

impl Consent {
    pub const VERSION: u32 = 1;
}

#[derive(Default, Deserialize)]
pub(crate) struct Presence {
    pub machines: Vec<Device>,
}

impl Presence {
    pub(super) fn validate(&self) -> Result<()> {
        let mut ids = std::collections::HashSet::new();
        let mut servers = std::collections::HashSet::new();
        for device in &self.machines {
            ensure!(
                !device.device_id.trim().is_empty() && ids.insert(&device.device_id),
                "Invalid Cloud machine list."
            );
            if let Some(id) = &device.server_id {
                ensure!(
                    !id.trim().is_empty()
                        && id
                            .strip_prefix("cloud:")
                            .is_none_or(|alias| alias == device.device_id)
                        && servers.insert(id),
                    "Ambiguous Cloud machine."
                );
            }
        }
        Ok(())
    }

    pub fn matches(&self, info: &ServerInfo) -> bool {
        let Some(id) = &info.cloud_device_id else {
            return false;
        };
        self.machines.iter().any(|device| {
            &device.device_id == id
                && device.server_id.as_ref().is_none_or(|s| s == &info.id)
                && (info.runner_sandbox.is_none() || device.cloud_sandbox())
        })
    }

    pub fn for_machine(&self, machine: &Machine, info: Option<&ServerInfo>) -> Option<&Device> {
        let info = info.filter(|info| self.matches(info))?;
        let local_id = info.cloud_device_id.as_deref()?;
        self.machines.iter().find(|device| {
            if machine.is_current {
                machine.id == info.id && device.device_id == local_id
            } else {
                device.device_id != local_id
                    && machine.id != info.id
                    && device.identifies(&machine.id)
            }
        })
    }

    pub fn merge(&self, machines: &mut Vec<Machine>, info: &ServerInfo) {
        if !self.matches(info) {
            return;
        }
        for device in &self.machines {
            if Some(&device.device_id) == info.cloud_device_id.as_ref()
                || device.ephemeral.is_some()
            {
                continue;
            }
            if let Some(listed) = machines.iter_mut().find(|m| device.identifies(&m.id)) {
                if !listed.is_current {
                    listed.name.clone_from(&device.name);
                    listed.online = device.online;
                    listed.last_seen.clone_from(&device.last_seen_at);
                    if listed.os.is_none() {
                        listed.os.clone_from(&device.os);
                    }
                    if listed.added_by.is_none() {
                        listed.added_by = device.added_by.as_ref().map(|by| by.name.clone());
                    }
                }
            } else {
                machines.push(Machine {
                    id: device
                        .server_id
                        .clone()
                        .unwrap_or_else(|| format!("cloud:{}", device.device_id)),
                    name: device.name.clone(),
                    online: device.online,
                    is_current: false,
                    os: device.os.clone(),
                    last_seen: device.last_seen_at.clone(),
                    added_by: device.added_by.as_ref().map(|by| by.name.clone()),
                    ephemeral: None,
                });
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Device {
    pub device_id: String,
    pub public_key: Option<String>,
    pub server_id: Option<String>,
    pub name: String,
    pub icon: Option<String>,
    pub online: bool,
    pub os: Option<String>,
    pub app_version: Option<String>,
    pub last_seen_at: Option<String>,
    pub ephemeral: Option<SandboxOrigin>,
    pub tunnel: Option<serde::de::IgnoredAny>,
    added_by: Option<Inviter>,
}

#[derive(Deserialize)]
struct Inviter {
    name: String,
}

impl Device {
    pub fn cloud_sandbox(&self) -> bool {
        self.ephemeral
            .as_ref()
            .and_then(|origin| origin.owner_device_id.as_deref())
            == Some("codevisor-cloud")
    }

    pub fn identifies(&self, id: &str) -> bool {
        self.server_id.as_deref() == Some(id) || id.strip_prefix("cloud:") == Some(&self.device_id)
    }
}

pub(crate) const ICONS: &[(&str, &str)] = &[
    ("laptopcomputer", "MacBook"),
    ("desktopcomputer", "iMac"),
    ("macmini", "Mac mini"),
    ("macstudio", "Mac Studio"),
    ("macpro.gen3", "Mac Pro"),
    ("pc", "PC"),
    ("server.rack", "Server"),
    ("externaldrive.connected.to.line.below", "Network Storage"),
    ("cpu", "Chip"),
    ("cloud", "Cloud"),
    ("globe", "Globe"),
    ("terminal", "Terminal"),
    ("house", "Home"),
    ("building.2", "Office"),
    ("flask", "Lab"),
];
