use super::*;
use sandboxes::{Accounts, RunnerIdentity, Sandbox};
use serde::de::IgnoredAny;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Device {
    device_id: String,
    server_id: Option<String>,
    online: bool,
    tunnel: Option<IgnoredAny>,
    ephemeral: Option<Origin>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Origin {
    owner_device_id: Option<String>,
    provider: String,
}

#[derive(Deserialize)]
struct Presence {
    machines: Vec<Device>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    id: String,
    name: String,
    device_id: Option<String>,
    machine_id: Option<String>,
    provider_machine_id: Option<String>,
    cancelled: Option<bool>,
    placeholder_pending: Option<bool>,
    account_id: Option<String>,
    provider: String,
    created_on: Option<String>,
    platform: Option<String>,
    state: String,
    power: Option<IgnoredAny>,
    runner: Option<Runner>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Runner {
    project_id: String,
}

pub(super) struct Directory {
    records: Vec<Record>,
    presence: Presence,
    accounts: Accounts,
}

impl Directory {
    pub async fn load(cloud: &CloudSession) -> Result<Self> {
        let (records, presence, accounts) = tokio::join!(
            cloud.get("sandboxes"),
            cloud.get("machines"),
            cloud.get("sandbox-accounts")
        );
        Ok(Self {
            records: records?,
            presence: presence?,
            accounts: accounts.unwrap_or_default(),
        })
    }

    pub fn resolve(&self, target: &Target) -> Option<(String, Sandbox)> {
        let device = target.device.as_str();
        let mut registrations = self.presence.machines.iter().filter(|m| {
            m.device_id == device
                || m.server_id
                    .as_deref()
                    .is_some_and(|id| id == device || id.strip_prefix("cloud:") == Some(device))
        });
        let registration = registrations.next()?;
        let origin = registration.ephemeral.as_ref()?;
        if registration.device_id != device
            || registrations.next().is_some()
            || !registration.online
            || registration.tunnel.is_none()
            || origin.owner_device_id.as_deref() != Some("codevisor-cloud")
            || registration
                .server_id
                .as_deref()
                .is_some_and(|id| id != device && id.strip_prefix("cloud:") != Some(device))
        {
            return None;
        }
        let mut matches = self
            .records
            .iter()
            .filter(|r| r.id == target.sandbox || r.device_id.as_deref() == Some(device));
        let record = matches.next()?;
        let project = &record.runner.as_ref()?.project_id;
        let provider_machine = record.provider_machine_id.as_ref()?;
        if matches.next().is_some()
            || record.id != target.sandbox
            || record.device_id.as_deref() != Some(device)
            || record.machine_id.as_deref().is_some_and(|id| {
                id.strip_prefix("cloud:") != Some(device)
                    && Some(id) != registration.server_id.as_deref()
            })
            || record.created_on.as_deref() != Some("codevisor-cloud")
            || record.platform.as_deref() != Some("linux")
            || record.provider != origin.provider
            || !matches!(
                record.provider.as_str(),
                "daytona" | "e2b" | "instabox" | "runpod" | "vercel" | "modal"
            )
            || provider_machine.trim().is_empty()
            || record.cancelled == Some(true)
            || record.placeholder_pending == Some(true)
            || record.state != "ready"
            || record.power.is_some()
            || !routes::valid_id(project)
            || record.name.trim().is_empty()
        {
            return None;
        }
        let sandbox = Sandbox::runner(
            &record.provider,
            record.account_id.clone(),
            &self.accounts,
            &record.id,
            device,
            RunnerIdentity {
                project: project.clone(),
                provider_machine: provider_machine.clone(),
            },
        );
        Some((record.name.clone(), sandbox))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::updates::tests::decode;

    #[test]
    fn only_a_unique_running_cloud_registration_can_select_a_runner() {
        let target = Target {
            sandbox: "box".into(),
            device: "guest".into(),
        };
        let record = json!({
            "id":"box", "name":"Build", "deviceId":"guest", "machineId":"cloud:guest",
            "provider":"daytona", "providerMachineId":"vm", "accountId":"work",
            "createdOn":"codevisor-cloud", "platform":"linux", "state":"ready", "runner":{"projectId":"managed"}
        });
        let device = json!({
            "deviceId":"guest", "online":true, "tunnel":{},
            "ephemeral":{"ownerDeviceId":"codevisor-cloud","provider":"daytona"}
        });
        let resolve = |records, machines| {
            Directory {
                records: decode(records),
                presence: decode(json!({"machines":machines})),
                accounts: decode(
                    json!({"accounts":[{"provider":"daytona","id":"work","label":"Work"}]}),
                ),
            }
            .resolve(&target)
        };
        let (name, sandbox) = resolve(json!([record]), json!([device])).unwrap();
        assert_eq!(name, "Build");
        assert_eq!(Group::new(&sandbox).title, "Daytona · Work");
        for (key, value) in [
            ("providerMachineId", json!("replacement")),
            ("runner", json!({"projectId":"different"})),
            ("accountId", json!("personal")),
        ] {
            let mut changed = record.clone();
            changed[key] = value;
            let (_, fresh) = resolve(json!([changed]), json!([device])).unwrap();
            assert!(fresh != sandbox, "{key}");
        }
        assert!(resolve(json!([record, record]), json!([device])).is_none());
        assert!(resolve(json!([record]), json!([device, device])).is_none());
        for (key, value) in [
            ("id", json!("new")),
            ("deviceId", json!("other")),
            ("machineId", json!("cloud:other")),
            ("provider", json!("e2b")),
            ("createdOn", json!("mac")),
            ("platform", json!("darwin")),
            ("state", json!("archived")),
            ("power", json!("paused")),
            ("runner", Value::Null),
            ("cancelled", json!(true)),
            ("placeholderPending", json!(true)),
            ("providerMachineId", Value::Null),
        ] {
            let mut changed = record.clone();
            changed[key] = value;
            assert!(
                resolve(json!([changed]), json!([device])).is_none(),
                "{key}"
            );
        }
        for (key, value) in [
            ("deviceId", json!("other")),
            ("serverId", json!("other")),
            ("online", json!(false)),
            ("tunnel", Value::Null),
            (
                "ephemeral",
                json!({"provider":"daytona","ownerDeviceId":"mac"}),
            ),
        ] {
            let mut changed = device.clone();
            changed[key] = value;
            assert!(
                resolve(json!([record]), json!([changed])).is_none(),
                "{key}"
            );
        }
    }
}
