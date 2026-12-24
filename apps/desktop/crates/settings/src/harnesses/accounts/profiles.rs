use super::*;
use credentials::Document;
use shared_profiles::{DEFAULT, Edit, Selection, SharedProfiles};

const HARNESS: &str = "opencode";

pub(in crate::harnesses) struct Profiles {
    items: Vec<Item>,
    selected: Option<usize>,
    shared: Option<Selection>,
}

struct Item {
    id: String,
    name: String,
    active: bool,
    managed: bool,
}

impl Profiles {
    pub fn shared(document: &Document) -> Result<Self> {
        let list = SharedProfiles::load(document)?;
        let shared = Selection::new(document, &list.active_profile_id);
        let mut items = vec![Item {
            id: DEFAULT.into(),
            name: "Default Profile".into(),
            active: list.active_profile_id == DEFAULT,
            managed: false,
        }];
        items.extend(list.profiles.into_iter().map(|profile| Item {
            active: list.active_profile_id == profile.id,
            id: profile.id,
            name: profile.label,
            managed: true,
        }));
        let selected = items.iter().position(|p| p.active);
        Ok(Self {
            items,
            selected,
            shared: Some(shared),
        })
    }

    pub fn machine(accounts: &[Account], requested: Option<&str>) -> Self {
        let items: Vec<_> = accounts
            .iter()
            .map(|account| Item {
                id: account.id.clone(),
                name: profile_name(account, accounts),
                managed: account.profile_kind == "managed",
                active: account.is_active,
            })
            .collect();
        let selected = if let Some(id) = requested {
            items.iter().position(|p| p.id == id)
        } else {
            items
                .iter()
                .position(|p| p.active)
                .or_else(|| (!items.is_empty()).then_some(0))
        };
        Self {
            items,
            selected,
            shared: None,
        }
    }

    fn current(&self) -> Option<&Item> {
        self.items.get(self.selected?)
    }

    pub fn id(&self) -> Option<&str> {
        Some(&self.current()?.id)
    }

    pub fn default_selected(&self) -> bool {
        self.current().is_some_and(|item| !item.managed)
    }

    pub fn section(&self, ui: &Ui, page: &AccountPage) -> Div {
        let next = self.items.iter().filter(|p| p.managed).count() + 1;
        let create = self.editor(page, None, format!("Profile {next}"));
        let mut choices: Vec<_> = self
            .items
            .iter()
            .enumerate()
            .map(|(index, item)| {
                let action = match &self.shared {
                    Some(shared) => shared.action(&page.host, Edit::Select(item.id.clone())),
                    None => select(page, item.id.clone(), item.active),
                };
                (item.name.clone(), self.selected == Some(index), action)
            })
            .collect();
        choices.push(("New Profile…".into(), false, create));
        let current = self.current();
        if let Some(item) = current.filter(|item| item.managed) {
            let name = &item.name;
            let rename = self.editor(page, Some(item.id.clone()), name.clone());
            choices.push((format!("Rename “{name}”…"), false, rename));
            choices.push((format!("Remove “{name}”…"), false, self.remove(page, item)));
        }
        let name = current.map_or("Choose Profile", |p| p.name.as_str());
        let selector = ui.named_menu(
            "opencode-profile",
            name.to_owned(),
            format!("Profile, {name}"),
            choices,
        );
        let mut row = ui.line("Profile", "").child(selector);
        if let Some(item) = current.filter(|item| !item.active) {
            row = row.child(ui.button(
                "activate-profile",
                "Use",
                select(page, item.id.clone(), false),
            ));
        }
        ui.section("", vec![row])
    }

    fn editor(&self, page: &AccountPage, id: Option<String>, label: String) -> Action {
        let page = page.clone();
        let shared = self.shared.clone();
        Action::edit(move || {
            let page = page.clone();
            let shared = shared.clone();
            let id = id.clone();
            let (title, submit) = if id.is_some() {
                ("Rename Profile", "Rename")
            } else {
                ("New Profile", "Add")
            };
            Form::new(title, submit, move |v| {
                let name = v.text("label");
                Ok(match (&shared, &id) {
                    (Some(shared), Some(id)) => {
                        shared.action(&page.host, Edit::Rename(id.clone(), name.into()))
                    }
                    (Some(shared), None) => shared.action(&page.host, Edit::create(name)),
                    (None, Some(id)) => {
                        page.host.save(AccountApi::member(HARNESS, id).rename(name))
                    }
                    (None, None) => create(&page, name),
                })
            })
            .field(
                Field::new("label", "Name")
                    .initial(label.clone())
                    .required(),
            )
            .require_complete()
        })
    }

    fn remove(&self, page: &AccountPage, item: &Item) -> Action {
        let (action, scope) = if let Some(shared) = &self.shared {
            (
                shared.action(&page.host, Edit::Remove(item.id.clone())),
                "across machines using shared profiles".to_owned(),
            )
        } else {
            let call = AccountApi::member(HARNESS, &item.id).remove();
            let mut next = page.clone();
            next.scope = Scope::Machine { profile: None };
            let action = page.host.then(call, move |pane, _: Value, cx| {
                pane.history.current = Page::HarnessAccounts(next.clone());
                pane.saved(cx);
            });
            (action, format!("on {}", page.host.name))
        };
        action.confirm(
            format!("Remove “{}” from OpenCode?", item.name),
            format!("This deletes the profile and its saved provider credentials {scope}. Agents using this profile may lose access."),
            "Remove Profile",
        )
    }
}

pub(super) fn profile_name(account: &Account, accounts: &[Account]) -> String {
    if account.default_profile() {
        return "Default Profile".into();
    }
    if account.label.starts_with("OpenCode profile ")
        && let Some(index) = accounts
            .iter()
            .filter(|a| a.profile_kind == "managed")
            .position(|a| a.id == account.id)
    {
        return format!("Profile {}", index + 1);
    }
    account.label.clone()
}

fn create(page: &AccountPage, name: &str) -> Action {
    let api = AccountApi::new(HARNESS);
    let next = page.clone();
    page.host
        .then(api.create(Some(name)), move |pane, account: Account, cx| {
            if !api.accepts(&account) || account.profile_kind != "managed" {
                pane.error =
                    Some("Couldn’t verify the new OpenCode profile. Refresh and try again.".into());
                return;
            }
            pane.form = None;
            select(&next, account.id, account.is_active).invoke(pane, cx);
        })
}

fn select(page: &AccountPage, id: String, active: bool) -> Action {
    let page = page.machine_profile(id.clone());
    Action::new(move |pane, cx| {
        let page = page.clone();
        let host = page.host.clone();
        let activate = AccountApi::member(HARNESS, &id).activate();
        pane.run(cx, async move {
            Ok(active || host.send::<Value>(activate).await.is_ok())
        }, move |pane, active, cx| {
            pane.history.current = Page::HarnessAccounts(page);
            pane.saved(cx);
            if !active {
                pane.message = Some("Check this profile’s provider sign-ins, then choose Use to make it active.".into());
            }
        });
    })
}
