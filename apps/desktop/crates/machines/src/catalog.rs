use crate::{
    fields::{Choice, Field, Kind, Limits, Value, Values},
    machine::Machine,
    sandbox::Sandbox,
    sandbox_api::Source,
};
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize, Default)]
pub(crate) struct Vendors {
    pub providers: Vec<Vendor>,
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub maximums: BTreeMap<String, Limits>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Vendor {
    pub id: String,
    pub display_name: String,
    pub setup_instructions: Option<String>,
    pub sandbox_noun: String,
    pub tested: bool,
    pub account_fields: Vec<Field>,
    pub profile_fields: Vec<Field>,
}

impl Vendor {
    pub fn default_name(&self) -> String {
        let mut chars = self.sandbox_noun.chars();
        match chars.next() {
            Some(c) => c.to_uppercase().to_string() + chars.as_str(),
            None => String::new(),
        }
    }

    pub fn instructions(&self) -> Option<String> {
        self.setup_instructions.clone().or_else(|| {
            self.account_fields
                .iter()
                .find(|field| field.kind == Kind::Secret)?
                .help
                .clone()
        })
    }
}

#[derive(Deserialize)]
pub(crate) struct Accounts {
    pub accounts: Vec<Account>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Account {
    #[serde(skip)]
    pub source: Source,
    pub id: String,
    pub provider: String,
    pub label: Option<String>,
    pub identity: Option<String>,
    pub values: Values,
    pub secrets_set: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct Profiles {
    pub profiles: Vec<Profile>,
}

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Profile {
    #[serde(skip)]
    pub source: Source,
    pub id: String,
    pub name: String,
    pub provider: String,
    pub account_id: Option<String>,
    pub values: Values,
}

#[derive(Deserialize)]
pub(crate) struct Availability {
    pub profiles: Vec<ProfileStatus>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileStatus {
    pub profile_id: String,
    pub disabled_reason: Option<String>,
    #[serde(default)]
    pub full: bool,
}

#[derive(Default)]
pub(crate) struct Catalog {
    pub vendors: Vendors,
    pub accounts: Vec<Account>,
    pub profiles: Vec<Profile>,
    pub availability: Vec<ProfileStatus>,
}

impl Catalog {
    pub fn vendor(&self, id: &str) -> Option<&Vendor> {
        self.vendors.providers.iter().find(|v| v.id == id)
    }

    pub fn account(&self, id: &str) -> Option<&Account> {
        self.accounts.iter().find(|a| a.id == id)
    }

    pub fn profile(&self, id: &str) -> Option<&Profile> {
        self.profiles.iter().find(|p| p.id == id)
    }

    pub fn unavailable(&self, id: &str) -> Option<&str> {
        let profile = self.profile(id)?;
        if let Some(reason) = self.profile_problem(profile) {
            return Some(reason);
        }
        let status = self.availability.iter().find(|s| s.profile_id == id)?;
        status
            .disabled_reason
            .as_deref()
            .or(status.full.then_some("At capacity"))
    }

    pub fn profile_problem(&self, profile: &Profile) -> Option<&'static str> {
        let Some(vendor) = self.vendor(&profile.provider) else {
            return Some("Vendor unavailable");
        };
        if !vendor.account_fields.is_empty()
            && !profile
                .account_id
                .as_deref()
                .and_then(|id| self.account(id))
                .is_some_and(|account| account.provider == profile.provider)
        {
            return Some("Provider unavailable");
        }
        None
    }

    pub fn launch_choices(&self, machines: &[Machine]) -> Vec<Choice> {
        self.profiles
            .iter()
            .filter(|p| self.unavailable(&p.id).is_none())
            .map(|p| {
                let provider = p
                    .account_id
                    .as_deref()
                    .and_then(|id| self.account(id))
                    .map(|a| self.title(a, machines))
                    .unwrap_or_else(|| p.provider.clone());
                Choice::new(&p.id, format!("{} · {provider}", p.name))
            })
            .collect()
    }

    pub fn title(&self, account: &Account, machines: &[Machine]) -> String {
        let title = self.plain_title(account, machines);
        if let Some(label) = &account.label
            && !title.ends_with(label)
            && self
                .accounts
                .iter()
                .any(|a| a.id != account.id && self.plain_title(a, machines) == title)
        {
            return format!("{title} ({label})");
        }
        title
    }

    fn plain_title(&self, account: &Account, machines: &[Machine]) -> String {
        let vendor = self.vendor(&account.provider);
        let name = vendor.map(|v| &v.display_name).unwrap_or(&account.provider);
        let detail = match self.host(account) {
            Some(server_id) => Some(
                machines
                    .iter()
                    .find(|m| m.id == server_id)
                    .map_or("another Mac", |m| m.name.as_str()),
            ),
            None => account.identity.as_deref().or(account.label.as_deref()),
        };
        detail.map_or_else(|| name.clone(), |detail| format!("{name} · {detail}"))
    }

    pub fn host<'a>(&self, account: &'a Account) -> Option<&'a str> {
        let key = &self
            .vendor(&account.provider)?
            .account_fields
            .iter()
            .find(|f| f.kind == Kind::Machine)?
            .key;
        match account.values.get(key)? {
            Value::Text(id) => Some(id),
            _ => None,
        }
    }

    pub fn removal(&self, id: &str, machines: &[Machine], sandboxes: &[Sandbox]) -> String {
        let hosted = self.account(id).is_some_and(|a| cloud_hosted(&a.provider));
        let profiles = self
            .profiles
            .iter()
            .filter(|p| p.account_id.as_deref() == Some(id))
            .count();
        let running: Vec<_> = sandboxes.iter().filter(|s| s.uses(id)).collect();
        let workspaces = running.iter().filter(|s| s.workspace_id.is_some()).count();
        let mut parts = vec!["This removes the provider and its credentials.".to_owned()];
        let last_cloud = hosted
            && self
                .accounts
                .iter()
                .all(|a| a.id == id || !cloud_hosted(&a.provider));
        if last_cloud {
            parts.push("Removing your last Cloud provider also clears saved Cloud sandbox credentials and workspace records. You’ll need to enable Sandboxes again.".into());
        }
        if profiles > 0 {
            parts.push(format!(
                "This also deletes {}.",
                counted(profiles, "profile")
            ));
        }
        if !running.is_empty() {
            let affected = if workspaces == 0 {
                String::new()
            } else if last_cloud {
                format!(" used by {}", counted(workspaces, "workspace"))
            } else {
                format!(" and archives {}", counted(workspaces, "workspace"))
            };
            parts.push(format!(
                "This destroys {}{affected}. Any work that isn’t pushed may be lost.",
                counted(running.len(), "sandbox")
            ));
        } else {
            parts.push(
                "Any sandboxes using it will be destroyed and unpushed work may be lost.".into(),
            );
        }
        let offline: Vec<_> = machines
            .iter()
            .filter(|m| !m.online && m.ephemeral.is_none())
            .map(|m| m.name.as_str())
            .collect();
        if !hosted && !offline.is_empty() {
            parts.push(format!("Offline machines ({}). Their sandboxes can keep running and cost money until they reconnect.", offline.join(", ")));
        }
        parts.join(" ")
    }
}

fn counted(count: usize, noun: &str) -> String {
    let suffix = match (count, noun) {
        (1, _) => "",
        (_, "sandbox") => "es",
        _ => "s",
    };
    format!("{count} {noun}{suffix}")
}

pub(crate) fn cloud_hosted(vendor: &str) -> bool {
    matches!(
        vendor,
        "daytona" | "e2b" | "instabox" | "runpod" | "vercel" | "modal"
    )
}
