use super::*;

#[derive(Default, Deserialize, PartialEq, Eq)]
struct Flags {
    flags: Vec<Flag>,
}

#[derive(Deserialize, PartialEq, Eq)]
struct Flag {
    id: String,
    title: String,
    description: String,
    enabled: bool,
}

impl Flags {
    fn enabled(&self, id: &str) -> bool {
        self.flags.iter().any(|flag| flag.id == id && flag.enabled)
    }

    fn replace(&mut self, updated: Flag) {
        if let Some(current) = self.flags.iter_mut().find(|flag| flag.id == updated.id) {
            *current = updated;
        }
    }
}

pub struct FeatureFlags {
    client: Client,
    voice: bool,
    current: Flags,
    loading: Option<Task<()>>,
}

impl FeatureFlags {
    pub fn new(client: Client, voice: bool) -> Self {
        Self {
            client,
            voice,
            current: Flags::default(),
            loading: None,
        }
    }

    pub(super) fn client(&self) -> &Client {
        &self.client
    }
    pub fn developer_mode(&self) -> bool {
        self.current.enabled("developerMode")
    }
    pub fn connected_agents(&self) -> bool {
        self.current.enabled("connectedAgents")
    }
    pub fn voice(&self) -> bool {
        self.voice && self.current.enabled("voice")
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        if self.client.is_runner() {
            return;
        }
        let client = self.client.clone();
        self.loading = Some(desktop_ui::run(
            cx,
            async move { client.get::<Flags>("/v1/feature-flags").await },
            |state, result, _| {
                state.loading = None;
                if let Ok(flags) = result {
                    state.current = flags;
                }
            },
        ));
    }

    fn changed(&mut self, updated: Flag, cx: &mut Context<Self>) {
        self.current.replace(updated);
        self.refresh(cx);
        cx.notify();
    }
}

impl SettingsPane {
    pub(super) fn features<'a>(&'a self, cx: &'a App) -> Option<&'a FeatureFlags> {
        self.client()?;
        Some(self.machine.as_ref()?.features.read(cx))
    }

    pub(super) fn refresh_flags(&mut self, cx: &mut Context<Self>) {
        if let Some(machine) = &self.machine {
            machine
                .features
                .update(cx, |features, cx| features.refresh(cx));
        }
    }

    pub(super) fn flags_changed(&mut self, features: Entity<FeatureFlags>, cx: &mut Context<Self>) {
        let features = features.read(cx);
        let agents = features.connected_agents();
        if !features.voice() {
            self.history.hide_voice();
            if matches!(self.history.current, Page::Tab(SettingsTab::Voice)) {
                self.navigate(Page::Tab(SettingsTab::Developer), cx);
            }
        }
        if self.loaded_agents != agents
            && self.history.current == Page::Tab(SettingsTab::Account)
            && !self.busy()
        {
            self.reload(cx);
        }
        cx.notify();
    }
}

pub(super) struct Developer;

impl Screen for Developer {
    fn body(&self, ui: &Ui) -> Div {
        let alpha = ui.pane.preferences.alpha_updates_enabled;
        let options = [("Stable", false), ("Alpha", true)]
            .into_iter()
            .map(|(title, value)| {
                (
                    title.into(),
                    alpha == value,
                    Action::preference(move |p| p.alpha_updates_enabled = value),
                )
            })
            .collect();
        let detail = if alpha {
            "The newest build from main, every 30 minutes. Expect some instability."
        } else {
            "Tested releases, published when a version is ready."
        };
        let channel = ui.line("Update channel", detail).child(ui.menu(
            "channel",
            if alpha { "Alpha" } else { "Stable" },
            options,
        ));
        let view = ui.stack().child(ui.section("App Version", vec![channel]));
        if ui.pane.machine.is_none() {
            let title = "Developer Mode";
            let row = ui.line(title, "Show the debug overlay command in the palette while disconnected. Connected machines use their own setting.").child(
                ui.toggle("offline-developer", title, ui.pane.preferences.offline_developer_mode,
                    Action::preference(|p| p.offline_developer_mode = !p.offline_developer_mode)),
            );
            return view.child(ui.section(
                "Experimental Features",
                vec![
                    row,
                    ui.connect("Manage other experimental features on a machine."),
                ],
            ));
        }
        let Some(features) = ui.pane.features(ui.cx) else {
            return view.child(ui.section(
                "Experimental Features",
                vec![ui.connect("Manage experimental features on a machine.")],
            ));
        };
        let mut rows: Vec<_> = features
            .current
            .flags
            .iter()
            .map(|flag| {
                let change = Call::Put(
                    format!("/v1/feature-flags/{}", segment(&flag.id)),
                    json!({"enabled":!flag.enabled}),
                )
                .then(|pane, updated: Flag, cx| {
                    if let Some(machine) = &pane.machine {
                        machine
                            .features
                            .update(cx, |features, cx| features.changed(updated, cx));
                    }
                    pane.saved(cx);
                });
                ui.line(flag.title.clone(), flag.description.clone())
                    .child(ui.toggle(flag.id.clone(), flag.title.clone(), flag.enabled, change))
            })
            .collect();
        if rows.is_empty() {
            rows.push(ui.empty(if features.loading.is_some() {
                "Loading experimental features…"
            } else {
                "Experimental features are unavailable."
            }));
        }
        view.child(ui.section("Experimental Features", rows))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flags(voice: bool) -> FeatureFlags {
        let client = Client::new("http://127.0.0.1:1", None).unwrap();
        let mut features = FeatureFlags::new(client, voice);
        features.current = serde_json::from_value(json!({"flags":[
            {"id":"connectedAgents","enabled":true,"title":"Agents","description":""},
            {"id":"voice","enabled":true,"title":"Voice","description":""},
            {"id":"developerMode","enabled":false,"title":"Developer","description":""},
        ]}))
        .unwrap();
        features
    }

    #[test]
    fn feature_reads_are_connection_scoped_and_respect_the_build() {
        let mut first = flags(false);
        let second = flags(true);
        assert!(!first.voice());
        assert!(second.voice());
        assert!(first.connected_agents());
        first.current.replace(Flag {
            id: "developerMode".into(),
            title: "Developer".into(),
            description: String::new(),
            enabled: true,
        });
        assert!(first.developer_mode());
        assert!(!second.developer_mode());
        assert!(first.connected_agents());
        assert_eq!(first.current.flags.len(), 3);
    }
}
