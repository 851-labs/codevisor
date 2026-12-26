mod profile;
pub(crate) use profile::OptionLoad;

use crate::{
    api::Data,
    catalog::{Account, Profile, Vendor},
    cloud::{Device, ICONS},
    fields::{
        Choice, Field, Invalid, Kind, Options, Section, Value, Values, initial_values, validated,
    },
    machine::Enrollment,
    operation::{Direct, Operation, Save},
    profile_password::ProfilePassword,
    sandbox::{Launch, Project},
};
use gpui::{Entity, FocusHandle, Subscription};
use gpui_component::input::InputState;
use std::collections::BTreeMap;

pub(crate) enum Target {
    Direct,
    Ssh,
    Join,
    Machine {
        device: String,
        machine: String,
        original: String,
    },
    Provider {
        vendor: String,
        id: Option<String>,
    },
    Profile {
        vendor: String,
        id: Option<String>,
        account: String,
    },
    Launch(Vec<Project>),
}

pub(crate) struct Editor {
    pub target: Target,
    pub title: String,
    pub submit: &'static str,
    pub note: Option<String>,
    pub fields: Vec<Field>,
    pub draft: Values,
    pub inputs: BTreeMap<String, (Entity<InputState>, Subscription)>,
    pub pickers: BTreeMap<String, FocusHandle>,
    pub choices_revision: std::rc::Rc<()>,
    pub option_load: OptionLoad,
    pub advanced: bool,
    pub invalid: Option<Invalid>,
    pub guide: bool,
    secrets: Vec<String>,
    profile_password: Option<ProfilePassword>,
    saved: Values,
}

impl Editor {
    fn new(
        target: Target,
        title: impl Into<String>,
        submit: &'static str,
        fields: Vec<Field>,
        values: Values,
    ) -> Self {
        let draft = initial_values(&fields, &values);
        let mut editor = Self {
            title: title.into(),
            submit,
            target,
            fields,
            saved: draft.clone(),
            draft,
            note: None,
            inputs: BTreeMap::new(),
            pickers: BTreeMap::new(),
            choices_revision: std::rc::Rc::new(()),
            option_load: OptionLoad::Ready,
            advanced: false,
            invalid: None,
            secrets: Vec::new(),
            profile_password: None,
            guide: false,
        };
        editor.advanced = !editor.custom_fields().is_empty();
        editor
    }

    pub fn direct() -> Self {
        let mut url = Field::text("origin", "Server URL", true);
        url.placeholder = Some("https://server.example.com".into());
        let token = Field {
            kind: Kind::Secret,
            ..Field::text("token", "Connection token", false)
        };
        let mut editor = Self::new(
            Target::Direct,
            "Connect to Server",
            "Connect",
            vec![url, token],
            Values::new(),
        );
        editor.note = Some(
            "Connect directly to a Codevisor server. Use its connection token if required.".into(),
        );
        editor
    }

    pub fn ssh() -> Self {
        let mut ssh = Field::text("ssh", "SSH destination", true);
        ssh.placeholder = Some("user@host or SSH alias".into());
        let mut port = Field::text("port", "SSH port", false);
        port.placeholder = Some("SSH default".into());
        let desktop = Field {
            kind: Kind::Boolean,
            ..Field::text("desktop", "Set up a Linux desktop", false)
        };
        let mut editor = Self::new(
            Target::Ssh,
            "Add via SSH",
            "Add Machine",
            vec![
                ssh,
                port,
                Field::text("name", "Machine name", false),
                desktop,
            ],
            Values::new(),
        );
        editor.note = Some("The connected server uses its SSH configuration and keys to install Codevisor and add the machine to your Cloud account. Password prompts aren’t supported.".into());
        editor
    }

    pub fn join() -> Self {
        let code = Field {
            kind: Kind::Secret,
            ..Field::text("invite", "One-time invite", true)
        };
        let mut editor = Self::new(
            Target::Join,
            "Join with Invite",
            "Join Account",
            vec![code, Field::text("name", "Machine name", false)],
            Values::new(),
        );
        editor.note = Some("Only use an invite from your own account. The account will have access to this server and its files.".into());
        editor
    }

    pub fn machine(id: &str, device: &Device, fallback: Option<&str>) -> Self {
        let original = device
            .icon
            .as_deref()
            .or(fallback)
            .filter(|name| ICONS.iter().any(|(key, _)| key == name))
            .unwrap_or("desktopcomputer")
            .to_owned();
        let values = Values::from([
            ("name".into(), Value::Text(device.name.clone())),
            ("icon".into(), Value::Text(original.clone())),
        ]);
        let icons = ICONS
            .iter()
            .map(|(value, label)| Choice::new(*value, *label))
            .collect();
        let target = Target::Machine {
            device: device.device_id.clone(),
            machine: id.into(),
            original,
        };
        Self::new(
            target,
            "Edit Machine",
            "Save",
            vec![
                Field::text("name", "Name", true),
                Field::choice("icon", "Icon", icons),
            ],
            values,
        )
    }

    pub fn provider(data: &Data, vendor: &Vendor, account: Option<&Account>) -> Self {
        let id = account.map(|a| a.id.clone());
        let (prefix, submit) = if id.is_some() {
            ("Edit", "Save")
        } else {
            ("Set Up", "Add Provider")
        };
        let mut values = account.map(|a| a.values.clone()).unwrap_or_default();
        let mut fields = vendor.account_fields.clone();
        data.configure_hosts(&mut fields, &mut values, account);
        if let Some(label) = account.and_then(|a| a.label.clone()) {
            values.insert("label".into(), Value::Text(label));
        }
        fields.push(Field {
            section: Section::Advanced,
            ..Field::text("label", "Label", false)
        });
        let target = Target::Provider {
            vendor: vendor.id.clone(),
            id,
        };
        let mut editor = Self::new(
            target,
            format!("{prefix} {}", vendor.display_name),
            submit,
            fields,
            values,
        );
        editor.secrets = account.map(|a| a.secrets_set.clone()).unwrap_or_default();
        editor.note = vendor.instructions();
        editor
    }

    pub fn profile(
        vendor: &Vendor,
        account: &Account,
        profile: Option<&Profile>,
        options: &Options,
    ) -> Self {
        let mut values = profile.map(|p| p.values.clone()).unwrap_or_default();
        let (name, title, submit) = match profile {
            Some(p) => (p.name.clone(), p.name.clone(), "Save"),
            None => (vendor.default_name(), "New Profile".into(), "Add Profile"),
        };
        values.insert("name".into(), Value::Text(name));
        let mut fields = vec![Field::text("name", "Profile name", true)];
        fields.extend(vendor.profile_fields.clone());
        let target = Target::Profile {
            vendor: vendor.id.clone(),
            id: profile.map(|p| p.id.clone()),
            account: account.id.clone(),
        };
        let mut editor = Self::new(target, title, submit, fields, values);
        editor.profile_password = ProfilePassword::existing(vendor, account, profile);
        editor.fit_profile(vendor, profile, options);
        editor
    }

    pub fn launch(data: &Data, projects: Vec<Project>, profile_id: Option<&str>) -> Self {
        let profiles = data.catalog.launch_choices(&data.machines);
        let project_choices: Vec<_> = projects
            .iter()
            .map(|p| Choice::new(&p.id, &p.name))
            .collect();
        let mut values = Values::new();
        if let Some(id) = profile_id
            && profiles.iter().any(|p| p.value == id)
        {
            values.insert("profileId".into(), Value::Text(id.into()));
        }
        for (key, options) in [("profileId", &profiles), ("projectId", &project_choices)] {
            if let [choice] = options.as_slice() {
                values.insert(key.into(), Value::Text(choice.value.clone()));
            }
        }
        let note = if profiles.is_empty() {
            "No available sandbox profiles. Check the provider and profile status first."
        } else if projects.is_empty() {
            "Add a project to this server before starting a sandbox."
        } else {
            "Codevisor will prepare a workspace for this project. Your provider may charge for the sandbox."
        };
        let mut editor = Self::new(
            Target::Launch(projects),
            "New Sandbox",
            "Create Sandbox",
            vec![
                Field::choice("profileId", "Profile", profiles),
                Field::choice("projectId", "Project", project_choices),
                Field::text("name", "Name", false),
            ],
            values,
        );
        editor.note = Some(note.into());
        editor
    }

    pub fn offer(&mut self, field: Field) {
        let Some(previous) = self
            .fields
            .iter_mut()
            .find(|f| f.key == field.key && f.kind == Kind::Choice)
        else {
            self.invalid = Some(Invalid::at("", "Update Codevisor to choose this setting."));
            return;
        };
        let Some(choices) = field
            .choices
            .as_ref()
            .filter(|choices| field.kind == Kind::Choice && !choices.is_empty() && !field.secret())
        else {
            self.invalid = Some(Invalid::at("", "The provider didn’t return any choices."));
            return;
        };
        let key = field.key.clone();
        let offered =
            |v: &Value| matches!(v, Value::Text(id) if choices.iter().any(|c| &c.value == id));
        if !self.draft.get(&key).is_some_and(offered) {
            self.draft.remove(&key);
            if let Some(default) = &field.default
                && offered(default)
            {
                self.draft.insert(key.clone(), default.clone());
            }
        }
        *previous = field;
        self.choices_revision = std::rc::Rc::new(());
        self.refuse(Invalid::at(&key, "Choose an option to continue."));
    }

    pub fn refuse(&mut self, invalid: Invalid) {
        if self
            .fields
            .iter()
            .any(|f| f.key == invalid.key && f.section == Section::Advanced)
        {
            self.advanced = true;
        }
        self.invalid = Some(invalid);
    }

    pub fn custom_fields(&self) -> Vec<String> {
        self.fields
            .iter()
            .filter(|field| {
                field.section == Section::Advanced
                    && field.visible(&self.draft)
                    && self.draft.get(&field.key).is_some_and(|v| {
                        !v.text().trim().is_empty() && Some(v) != field.default.as_ref()
                    })
            })
            .map(|field| field.label.clone())
            .collect()
    }

    pub fn text(&self, key: &str) -> String {
        self.draft.get(key).map(Value::text).unwrap_or_default()
    }

    pub fn saved_secret(&self, key: &str) -> bool {
        self.secrets.iter().any(|k| k == key)
            || self.profile_password.as_ref().is_some_and(|p| p.saved(key))
    }

    pub fn editing_profile(&self) -> bool {
        matches!(self.target, Target::Profile { id: Some(_), .. })
    }

    pub fn dirty(&self) -> bool {
        self.saved != self.draft
    }

    pub fn did_save(&mut self, saved: Values, profile: &Profile) {
        if let Some(previous) = &mut self.profile_password {
            previous.accepted(profile);
        }
        self.saved = saved;
        self.invalid = None;
    }

    pub fn gpu_cost(&self) -> Option<f64> {
        if !matches!(&self.target, Target::Profile { vendor, .. } if vendor == "runpod") {
            return None;
        }
        let gpu = self.text("gpu");
        let count = self
            .text("gpuCount")
            .parse::<u32>()
            .ok()
            .filter(|n| *n > 0)?;
        let choices = self
            .fields
            .iter()
            .find(|f| f.key == "gpu")?
            .choices
            .as_ref()?;
        choices.iter().find(|c| c.value == gpu)?.hourly_cost(count)
    }

    pub fn filled(&self) -> bool {
        self.fields
            .iter()
            .filter(|f| f.required && f.applicable(&self.draft))
            .all(|field| {
                field.awaiting_choices()
                    || (field.secret() && self.saved_secret(&field.key))
                    || self.draft.get(&field.key).is_some_and(|v| match v {
                        Value::Text(s) => !s.trim().is_empty(),
                        _ => true,
                    })
            })
    }

    pub fn operation(&self) -> Result<Operation, Invalid> {
        let mut values = validated(&self.fields, &self.draft, &self.secrets)?;
        let name = self.text("name").trim().to_owned();
        if matches!(
            self.target,
            Target::Machine { .. } | Target::Join | Target::Ssh
        ) && name.encode_utf16().count() > 120
        {
            return Err(Invalid::at("name", "Use up to 120 characters."));
        }
        Ok(match &self.target {
            Target::Direct => {
                let direct = Direct::new(&self.text("origin"), &self.text("token"))
                    .map_err(|error| Invalid::at("origin", error))?;
                Operation::Connect(direct)
            }
            Target::Ssh => {
                let desktop = matches!(self.draft.get("desktop"), Some(Value::Flag(true)));
                let request =
                    Enrollment::new(&self.text("ssh"), &name, &self.text("port"), desktop)
                        .map_err(|e| {
                            Invalid::at(if e.contains("port") { "port" } else { "ssh" }, e)
                        })?;
                Operation::Add(request)
            }
            Target::Join => Operation::Join {
                code: self
                    .text("invite")
                    .try_into()
                    .map_err(|message: &'static str| Invalid::at("invite", message))?,
                name,
            },
            Target::Machine {
                device,
                original,
                machine,
            } => {
                let icon = self.text("icon");
                Operation::Edit {
                    machine: machine.clone(),
                    device: device.clone(),
                    name,
                    icon: (icon != *original).then_some(icon),
                }
            }
            Target::Provider { vendor, id } => {
                let label = values.remove("label").map(|v| v.text());
                Operation::Save(Save {
                    password: None,
                    id: id.clone(),
                    provider: vendor.clone(),
                    label,
                    name: None,
                    account_id: None,
                    values,
                })
            }
            Target::Profile {
                vendor,
                id,
                account,
            } => {
                values.remove("name");
                if let Some(existing) = &self.profile_password {
                    existing.retain(&mut values);
                }
                Operation::Save(Save {
                    password: self.profile_password.clone(),
                    id: id.clone(),
                    provider: vendor.clone(),
                    label: None,
                    name: Some(name),
                    account_id: Some(account.clone()),
                    values,
                })
            }
            Target::Launch(projects) => {
                let id = self.text("projectId");
                let project = projects
                    .iter()
                    .find(|p| p.id == id)
                    .ok_or_else(|| Invalid::at("projectId", "Choose a project."))?;
                Operation::Create(Launch::new(self.text("profileId"), project, name)?)
            }
        })
    }
}
