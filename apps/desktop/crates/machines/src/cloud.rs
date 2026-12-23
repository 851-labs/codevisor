//! Account-scoped calls are opt-in. Never derive the account origin or bearer
//! from a server response, a machine invite, or the server's connection token.
use crate::machine::{Machine, ServerInfo, is_local};
use anyhow::{Result, ensure};
use desktop_core::{checked, segment};
use reqwest::{Method, RequestBuilder, header::HeaderValue};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use url::Url;

/// A signed-in user's separate Codevisor Cloud session. Authentication and
/// credential persistence stay with the shell.
#[derive(Clone)]
pub struct CloudSession {
    origin: String,
    authorization: HeaderValue,
    http: reqwest::Client,
}

impl CloudSession {
    pub fn new(origin: &str, token: &str) -> Result<Self> {
        let url = Url::parse(origin)?;
        ensure!(
            (url.scheme() == "https" || (url.scheme() == "http" && is_local(origin)))
                && url.has_host()
                && url.username().is_empty()
                && url.password().is_none()
                && url.path() == "/"
                && url.query().is_none()
                && url.fragment().is_none(),
            "Use an HTTPS Cloud origin or a loopback development origin."
        );
        ensure!(!token.trim().is_empty(), "A Cloud session is required.");
        let mut authorization = HeaderValue::from_str(&format!("Bearer {}", token.trim()))?;
        authorization.set_sensitive(true);
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()?;
        Ok(Self {
            origin: url.origin().ascii_serialization(),
            authorization,
            http,
        })
    }

    pub(crate) fn request(&self, method: Method, path: &str) -> RequestBuilder {
        self.http
            .request(method, format!("{}/api/{path}", self.origin))
            .header(reqwest::header::AUTHORIZATION, self.authorization.clone())
    }

    pub(crate) async fn machines(&self) -> Result<Presence> {
        let response = self.request(Method::GET, "machines").send().await?;
        Ok(checked(response).await?.json().await?)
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
            .request(Method::PATCH, &format!("machines/{}", segment(id)))
            .json(&update)
            .send()
            .await?;
        checked(response).await?;
        Ok(())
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
        Ok(checked(request.send().await?).await?.json().await?)
    }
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
    pub fn for_machine(&self, machine: &Machine, info: Option<&ServerInfo>) -> Option<&Device> {
        let local_id = info?.cloud_device_id.as_deref()?;
        if !self.machines.iter().any(|d| d.device_id == local_id) {
            return None;
        }
        self.machines.iter().find(|device| {
            if machine.is_current {
                device.device_id == local_id
            } else {
                device.server_id.as_deref() == Some(&machine.id)
                    || machine.id.strip_prefix("cloud:") == Some(&device.device_id)
            }
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Device {
    pub device_id: String,
    pub server_id: Option<String>,
    pub name: String,
    pub icon: Option<String>,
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
