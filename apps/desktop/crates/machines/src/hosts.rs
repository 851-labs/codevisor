use crate::{
    MachinesPane, Page,
    api::Data,
    catalog::{Account, Vendors},
    editor::Target,
    fields::{Choice, Field, Kind, Limits, Options, Value, Values},
    machine::ServerInfo,
};
use anyhow::{Result, ensure};
use desktop_core::Client;
use gpui::Context;
use std::collections::BTreeMap;

#[derive(Clone)]
pub struct SandboxHost {
    server_id: String,
    device_id: String,
    capabilities: Vec<String>,
    maximums: BTreeMap<String, Limits>,
}

impl SandboxHost {
    pub async fn load(client: &Client) -> Result<Self> {
        ensure!(!client.is_runner(), "A chat runner can’t host sandboxes.");
        let (info, vendors) = tokio::try_join!(
            client.get::<ServerInfo>("/v1/info"),
            client.get::<Vendors>("/v1/sandbox-providers"),
        )?;
        let device_id = info
            .cloud_device_id
            .ok_or_else(|| anyhow::anyhow!("Host isn’t linked to Cloud."))?;
        ensure!(
            !device_id.is_empty() && !info.id.is_empty(),
            "Missing host identifier."
        );
        Ok(Self {
            server_id: info.id,
            device_id,
            capabilities: vendors.capabilities,
            maximums: vendors.maximums,
        })
    }
}

impl MachinesPane {
    pub fn set_sandbox_hosts(&mut self, hosts: Vec<SandboxHost>, cx: &mut Context<Self>) {
        self.data.hosts = hosts;
        self.update_host_choices();
        cx.notify();
    }

    pub(super) fn update_host_choices(&mut self) {
        self.data.hosts.retain(|host| {
            self.remote
                .as_ref()
                .is_some_and(|access| !access.changed_keys.contains(&host.device_id))
        });
        if let Page::Editor(editor) = &mut self.page
            && let Target::Provider { id, .. } = &editor.target
        {
            let account = id.as_deref().and_then(|id| self.data.catalog.account(id));
            self.data
                .configure_hosts(&mut editor.fields, &mut editor.draft, account);
        }
    }
}

impl Data {
    fn reachable_hosts(&self) -> impl Iterator<Item = (&SandboxHost, &str)> {
        self.hosts.iter().filter_map(|host| {
            let machine = self.machine(&host.server_id)?;
            let device = self.device(machine)?;
            (!machine.is_current
                && machine.online
                && device.online
                && device.ephemeral.is_none()
                && device.device_id == host.device_id
                && !host.capabilities.is_empty())
            .then_some((host, machine.name.as_str()))
        })
    }

    pub fn host_options(&self, account: &Account) -> Options {
        let mut options = Options::default();
        if let Some(id) = self.catalog.host(account) {
            let maximums = if self.info.as_ref().is_some_and(|s| s.id == id) {
                Some(&self.catalog.vendors.maximums)
            } else {
                self.reachable_hosts()
                    .find(|(h, _)| h.server_id == id)
                    .map(|(h, _)| &h.maximums)
            };
            if let Some(limits) = maximums.and_then(|m| m.get(&account.provider)) {
                options.maximums.clone_from(limits);
            }
        }
        options
    }

    pub fn configure_hosts(
        &self,
        fields: &mut [Field],
        values: &mut Values,
        account: Option<&Account>,
    ) {
        for field in fields.iter_mut().filter(|f| f.kind == Kind::Machine) {
            let supports = |capabilities: &[String]| {
                field
                    .capability
                    .as_ref()
                    .is_none_or(|capability| capabilities.contains(capability))
            };
            let mut choices = Vec::new();
            if let Some(server) = &self.info
                && supports(&self.catalog.vendors.capabilities)
            {
                choices.push(Choice::new(&server.id, &server.name));
            }
            for (host, name) in self.reachable_hosts() {
                if supports(&host.capabilities)
                    && !choices.iter().any(|c| c.value == host.server_id)
                {
                    choices.push(Choice::new(&host.server_id, name));
                }
            }
            if let Some(Value::Text(id)) = account.and_then(|a| a.values.get(&field.key))
                && !id.is_empty()
                && !choices.iter().any(|c| c.value == *id)
            {
                let name = self.machine(id).map_or("Another Mac", |m| &m.name);
                choices.push(Choice::new(id, format!("{name} (unavailable)")));
            }
            if let Some(value) = values.get(&field.key) {
                if !choices.iter().any(|c| c.value == value.text()) {
                    values.remove(&field.key);
                }
            } else if let [only] = choices.as_slice() {
                values.insert(field.key.clone(), Value::Text(only.value.clone()));
            }
            field.choices = Some(choices);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    #[test]
    fn the_mac_picker_and_limits_use_only_capable_online_hosts_on_the_account() {
        let mut data = Data {
            info: Some(from_value(json!({"id":"here","name":"Here","platform":"darwin","version":"0","cloudDeviceId":"owner"})).unwrap()),
            presence: from_value(json!({"machines":[
                {"deviceId":"owner","serverId":"here","name":"Here","online":true},
                {"deviceId":"other","serverId":"there","name":"Studio","online":true}
            ]})).unwrap(),
            machines: from_value(json!([{"id":"there","name":"Studio","isCurrent":false,"online":true}])).unwrap(),
            hosts: vec![SandboxHost{
                server_id: "there".into(), device_id:"other".into(), capabilities:vec!["vm".into()],
                maximums: from_value(json!({"tart":{"cpu":12}})).unwrap()
            }],
            ..Data::default()
        };
        data.catalog.vendors = from_value(json!({
            "capabilities":["vm"], "maximums":{"tart":{"cpu":4}}, "providers":[
                {"id":"tart","displayName":"Tart","tested":true,"sandboxNoun":"VM","profileFields":[],
                "accountFields":[{"key":"machineId","type":"machine","label":"Mac","capability":"vm","required":true}]}
            ]
        })).unwrap();
        let mut fields = data.catalog.vendor("tart").unwrap().account_fields.clone();
        let mut draft = Values::new();
        data.configure_hosts(&mut fields, &mut draft, None);
        assert!(draft.is_empty());
        assert_eq!(fields[0].choices.as_ref().unwrap().len(), 2);
        let account = from_value(json!({
            "id":"account","provider":"tart","values":{"machineId":"there"},"secretsSet":[]
        }))
        .unwrap();
        assert_eq!(data.host_options(&account).maximums["cpu"], 12.);
        data.hosts[0].device_id = "mismatch".into();
        assert!(data.host_options(&account).maximums.is_empty());
        data.hosts[0].device_id = "other".into();
        data.presence.machines[1].online = false;
        data.configure_hosts(&mut fields, &mut draft, None);
        assert_eq!(draft["machineId"].text(), "here");
        data.presence.machines[1].online = true;
        data.hosts[0].capabilities = vec!["other".into()];
        data.configure_hosts(&mut fields, &mut draft, None);
        assert_eq!(fields[0].choices.as_ref().unwrap().len(), 1);
    }
}
