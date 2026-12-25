use super::*;
use SettingsTab::*;

impl SettingsPane {
    pub(super) fn reload(&mut self, cx: &mut Context<Self>) {
        self.projects_dirty = false;
        self.chooser = None;
        self.error = None;
        self.poll = None;
        let page = self.history.current.clone();
        if matches!(page, Page::Tab(General | Notifications)) {
            self.refresh_notification_authorization(cx);
        }

        let client = if matches!(&page, Page::Tab(Updates)) {
            self.machine.as_ref().map(|machine| machine.client.clone())
        } else {
            self.client().cloned()
        };
        match (page, client) {
            (Page::Tab(General), client) => {
                self.screen.get_or_insert_with(general::local);
                if let Some(client) = client {
                    self.load(cx, async move { general::load(&client).await });
                }
            }
            (Page::Tab(Notifications), _) => self.load(cx, notifications::load()),
            (Page::Tab(Shortcuts), _) => self.screen = Some(Box::new(shortcuts::ShortcutsPage)),
            (Page::Tab(Developer), _) => self.screen = Some(Box::new(features::Developer)),
            (Page::Tab(Account), client) => self.reload_account(client, cx),
            (Page::Tab(tab @ (Machines | Sandboxes)), _) => {
                if self.machine.is_none() {
                    self.screen = Some(Box::new(Connect));
                } else if let Some(event) = self.machine_page.request(tab) {
                    cx.emit(event);
                }
            }
            (Page::BlockedPublishers, _) => {
                self.load(cx, plugins::publishers::load(self.cloud.clone()));
            }
            (_, None) => self.screen = Some(Box::new(Connect)),
            (Page::Tab(Voice), Some(_)) => self.reload_voice(cx),
            (Page::Tab(Updates), Some(client)) => {
                let alpha = self.preferences.alpha_updates_enabled;
                let routes = self.update_routes.clone();
                self.load(cx, async move {
                    updates::load_with_routes(&client, alpha, false, &routes).await
                });
            }
            (Page::Tab(Skills), Some(client)) => {
                self.load(cx, async move { skills::load(&client).await })
            }
            (Page::Tab(Projects), Some(client)) => self.load_project(client, None, cx),
            (Page::Project(id), Some(client)) => self.load_project(client, Some(id), cx),
            (Page::Tab(Harnesses), Some(client)) => {
                self.load(cx, async move { harnesses::load(&client).await })
            }
            (Page::Harness(id), Some(client)) => self.load_harness(client, id, cx),
            (Page::HarnessAccounts(page), Some(client)) => {
                self.load(cx, async move { page.load(&client).await })
            }
            (Page::Tab(Plugins), Some(client)) => {
                self.load(cx, async move { plugins::load(&client).await })
            }
            (Page::Plugin(id), Some(client)) => {
                let hosts = self.harness_routes.grants(&client);
                self.load(
                    cx,
                    async move { plugins::detail(&client, &id, hosts).await },
                );
            }
            (Page::PluginList(id, kind), Some(client)) => {
                self.load(cx, async move { plugins::list(&client, &id, kind).await })
            }
            (Page::Catalog, Some(client)) => {
                let cloud = self.cloud.clone();
                self.load(cx, async move {
                    plugins::catalog(&client, cloud.as_ref()).await
                });
            }
            (Page::Native, Some(client)) => {
                self.load(cx, async move { plugins::native(&client).await })
            }
        }
        cx.notify();
    }

    fn load_project(&mut self, client: Client, id: Option<String>, cx: &mut Context<Self>) {
        let routes = self.project_routes.clone();
        self.load(cx, async move {
            projects::load_with_routes(&client, id.as_ref(), &routes).await
        });
    }

    fn load(
        &mut self,
        cx: &mut Context<Self>,
        work: impl Future<Output = Result<Box<dyn Screen>>> + Send + 'static,
    ) {
        self.loading = Some(desktop_ui::run(cx, work, |pane, result, cx| {
            pane.loading = None;
            match result {
                Ok(screen) => pane.display(screen, cx),
                Err(e) => pane.error = Some(action::failure(&e, "load these settings")),
            }
        }));
    }
}

struct Connect;

impl Screen for Connect {
    fn body(&self, ui: &Ui) -> Div {
        let detail = if ui.pane.machine.is_some() {
            "This sandbox runs chats and workspace tools. Choose a machine to manage these settings."
        } else if ui.pane.current_tab() == Machines {
            "See your machines and manage their settings."
        } else {
            "These settings apply to a connected machine."
        };
        ui.stack()
            .when(
                ui.pane.current_tab() == Machines
                    && ui.pane.machine.is_none()
                    && ui.pane.network.available(false),
                |body| {
                    let network = ui.pane.network;
                    let row = ui
                        .line("Connect over LAN", network.description(false))
                        .child(network.control(false, ui.cx, move |pane, allowed, cx| {
                            if pane.current_tab() == Machines
                                && pane.machine.is_none()
                                && pane.network == network
                            {
                                cx.emit(SettingsEvent::DirectPathsChanged(allowed));
                            }
                        }));
                    body.child(ui.section("", vec![row]))
                },
            )
            .when(
                ui.pane.current_tab() == Plugins && ui.pane.cloud.is_some(),
                |body| body.child(plugins::publishers::manage(ui)),
            )
            .child(ui.section("", vec![ui.connect(detail)]))
    }
}
