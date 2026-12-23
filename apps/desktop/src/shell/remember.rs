use super::*;
use crate::profile::SavedServer;
use anyhow::{Context as _, Result, ensure};
use desktop_credentials::Kind;

pub(super) enum Persistence {
    Temporary,
    Save(Option<String>),
    Resume(String),
}

fn can_remember(client: &Client, token: bool) -> bool {
    !client.is_relayed()
        && (!token || !client.is_remote() || client.base_url().starts_with("https://"))
}

use desktop_account::persistent_origin as persistent_cloud;

fn verify_server(machine_id: &str, expected: &str) -> Result<()> {
    ensure!(
        machine_id == expected,
        "This server has changed. Forget the saved connection and verify the new address."
    );
    Ok(())
}

impl Shell {
    pub(super) fn connect_manually(
        &mut self,
        address: String,
        token: String,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let token = (!token.trim().is_empty()).then_some(token);
        let preference = if self.remember {
            Persistence::Save(token.clone())
        } else {
            Persistence::Temporary
        };
        self.start_connection(
            async move { Client::new(&address, token) },
            None,
            preference,
            w,
            cx,
        );
    }

    pub(super) fn save_connection(
        &mut self,
        preference: Persistence,
        client: &Client,
        machine: &Machine,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        let token = match preference {
            Persistence::Temporary => return Ok(()),
            Persistence::Resume(id) => return verify_server(&machine.id, &id),
            Persistence::Save(token) => token,
        };
        if !can_remember(client, token.is_some()) {
            self.credential_warning = Some(
                "Connected for this session. Saving a remote server token requires HTTPS.".into(),
            );
            return Ok(());
        }
        let origin = client.base_url().to_owned();
        let saved = SavedServer {
            name: machine.name.clone(),
            machine_id: machine.id.clone(),
            needs_token: token.is_some(),
        };
        let replaced_token = self.profile.update(cx, |p, _| {
            let prior = p.preferences.remembered.insert(origin.clone(), saved);
            p.save();
            prior.is_some_and(|s| s.needs_token)
        });
        if token.is_some() || replaced_token {
            self.write_credential(Kind::Direct, origin, token, cx);
        }
        Ok(())
    }

    fn write_credential(
        &self,
        kind: Kind,
        origin: String,
        token: Option<String>,
        cx: &mut Context<Self>,
    ) {
        let saving = token.is_some();
        let job = self.profile.read(cx).credentials.write(kind, origin, token);
        desktop_ui::run(cx,job, move |this,result,_| {
            if result.is_err() {
                let warning = if saving {
                    "Signed in for this session. Your system credential store could not save the token."
                } else {
                    "The system credential store could not delete a saved credential. Check Codevisor Rust Alpha in your password manager."
                };
                this.credential_warning = Some(warning.into());
            }
        }).detach();
    }

    pub(super) fn resume_server(&mut self, w: &mut Window, cx: &mut Context<Self>) -> bool {
        if env::var_os("CODEVISOR_DESKTOP_PICK_SERVER").is_some() {
            return false;
        }
        let Some(origin) = self.profile.read(cx).preferences.last_server.clone() else {
            return false;
        };
        self.reconnect(&origin, w, cx)
    }

    fn reconnect(&mut self, origin: &str, w: &mut Window, cx: &mut Context<Self>) -> bool {
        if let Some(index) = self
            .desks
            .iter()
            .position(|entry| entry.origin.as_deref() == Some(origin))
        {
            self.select(Some(index), w, cx);
            return true;
        }
        let profile = self.profile.read(cx);
        let Some(saved) = profile.preferences.remembered.get(origin).cloned() else {
            return false;
        };
        let read = saved
            .needs_token
            .then(|| profile.credentials.get(Kind::Direct, origin));
        let origin = origin.to_owned();
        let client = async move {
            let token = if let Some(read) = read {
                let endpoint = Client::new(&origin, None)?;
                ensure!(
                    can_remember(&endpoint, true),
                    "Saved tokens require HTTPS for remote servers."
                );
                Some(
                    read.await?
                        .context("No saved token. Connect again to update it.")?,
                )
            } else {
                None
            };
            Client::new(&origin, token)
        };
        self.start_connection(client, None, Persistence::Resume(saved.machine_id), w, cx);
        true
    }

    fn forget_server(&mut self, origin: &str, cx: &mut Context<Self>) {
        self.connecting = None;
        let removed = self.profile.update(cx, |p, _| {
            if p.preferences.last_server.as_deref() == Some(origin) {
                p.preferences.last_server = None;
            }
            let saved = p.preferences.remembered.remove(origin);
            p.save();
            saved
        });
        if removed.is_some_and(|s| s.needs_token) {
            self.write_credential(Kind::Direct, origin.into(), None, cx);
        }
        cx.notify();
    }

    pub(super) fn remembered_rows(&self, cx: &Context<Self>) -> Vec<gpui::AnyElement> {
        let saved = &self.profile.read(cx).preferences.remembered;
        saved
            .iter()
            .filter(|(origin, _)| {
                !self
                    .desks
                    .iter()
                    .any(|entry| entry.origin.as_ref() == Some(*origin))
            })
            .enumerate()
            .map(|(i, (origin, server))| {
                let address = origin.clone();
                let forget = origin.clone();
                row()
                    .gap_2()
                    .w_full()
                    .child(
                        Button::new(("saved", i))
                            .label(server.name.clone())
                            .flex_1()
                            .disabled(self.connecting.is_some())
                            .tooltip(origin.clone())
                            .on_click(cx.listener(move |this, _, w, cx| {
                                this.reconnect(&address, w, cx);
                            })),
                    )
                    .child(Button::new(("forget", i)).label("Forget").on_click(
                        cx.listener(move |this, _, _, cx| this.forget_server(&forget, cx)),
                    ))
                    .into_any_element()
            })
            .collect()
    }

    pub(super) fn connected_rows(&self, cx: &Context<Self>) -> Vec<gpui::AnyElement> {
        let saved = &self.profile.read(cx).preferences.remembered;
        self.desks
            .iter()
            .enumerate()
            .map(|(i, server)| {
                let remembered = server
                    .origin
                    .as_ref()
                    .filter(|origin| saved.contains_key(*origin))
                    .cloned();
                let desk = server.desk.downgrade();
                row()
                    .w_full()
                    .gap_2()
                    .child(
                        Button::new(("connected", i))
                            .flex_1()
                            .label(server.title.clone())
                            .disabled(self.connecting.is_some())
                            .on_click(cx.listener(move |this, _, w, cx| {
                                if let Some(entity) = desk.upgrade()
                                    && let Some(index) =
                                        this.desks.iter().position(|s| s.desk == entity)
                                {
                                    this.select(Some(index), w, cx);
                                }
                            })),
                    )
                    .when_some(remembered, |d, origin| {
                        d.child(
                            Button::new(("forget-open", i))
                                .label("Forget")
                                .tooltip("Remove the saved connection and keep this session open")
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.forget_server(&origin, cx)
                                })),
                        )
                    })
                    .into_any_element()
            })
            .collect()
    }

    pub(super) fn restore_account(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(origin) = Self::cloud_origin() else {
            return;
        };
        let saved = self.profile.read(cx);
        if !persistent_cloud(&origin) || saved.preferences.cloud_origin.as_deref() != Some(&origin)
        {
            return;
        }
        let get = saved.credentials.get(Kind::Cloud, &origin);
        self.restoring_cloud = Some(run_in(w, cx, get, |this, result, w, cx| {
            this.restoring_cloud = None;
            match result {
                Ok(Some(token)) if this.cloud.is_none() => {
                    this.prepare_account(w, cx);
                    if let Some(account) = &this.account {
                        account.update(cx, |view, cx| view.restore_token(token, cx));
                    }
                }
                Ok(None) => this.forget_cloud(cx),
                Err(_) => this.credential_warning = Some(
                    "Could not read the saved Codevisor Cloud session. Sign in again to reconnect."
                        .into(),
                ),
                _ => {}
            }
        }));
    }

    pub(super) fn remember_cloud(&mut self, origin: &str, token: &str, cx: &mut Context<Self>) {
        self.restoring_cloud = None;
        let Some(discovery) = Self::cloud_origin().filter(|url| persistent_cloud(url)) else {
            return;
        };
        if !persistent_cloud(origin) {
            return;
        }
        let origin = discovery.as_str();
        let previous = self.profile.update(cx, |p, _| {
            p.preferences.device_origins.insert(origin.to_owned());
            let saved = p.preferences.cloud_origin.replace(origin.into());
            p.save();
            saved
        });
        if let Some(old) = previous.filter(|old| old != origin) {
            self.write_credential(Kind::Cloud, old, None, cx);
        }
        self.write_credential(Kind::Cloud, origin.into(), Some(token.into()), cx);
    }

    pub(super) fn forget_cloud(&mut self, cx: &mut Context<Self>) {
        self.restoring_cloud = None;
        let old = self.profile.update(cx, |p, _| {
            let old = p.preferences.cloud_origin.take();
            p.save();
            old
        });
        if let Some(old) = old {
            self.write_credential(Kind::Cloud, old, None, cx);
        }
    }

    pub(super) fn forget_credentials(&mut self, cx: &mut Context<Self>) {
        self.forget_cloud(cx);
        let mut devices = self.profile.read(cx).preferences.device_origins.clone();
        if self.account.take().is_some()
            && let Some(current) = Self::cloud_origin().filter(|s| persistent_cloud(s))
        {
            devices.insert(current);
        }
        for origin in devices {
            self.write_credential(Kind::Device, origin, None, cx);
        }
        let servers = self.profile.read(cx).preferences.remembered.clone();
        for (origin, saved) in servers {
            if saved.needs_token {
                self.write_credential(Kind::Direct, origin, None, cx);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relay_urls_and_plaintext_remote_tokens_never_enter_saved_connections() {
        let bridge = Client::remote("http://127.0.0.1:10001", "temporary".into()).unwrap();
        let plain = Client::new("http://server.test:80", None).unwrap();
        let direct = Client::new("https://server.test", None).unwrap();
        let local = Client::new("http://127.0.0.1:10002", None).unwrap();
        for token in [true, false] {
            assert!(!can_remember(&bridge, token));
            assert!(can_remember(&local, token));
            assert!(can_remember(&direct, token));
        }
        assert!(!can_remember(&plain, true));
        assert!(can_remember(&plain, false));
    }

    #[test]
    fn loopback_development_cloud_sessions_do_not_use_the_system_keychain() {
        assert!(!persistent_cloud("http://localhost:3876"));
        assert!(!persistent_cloud("http://127.0.0.1:3876"));
        assert!(persistent_cloud("https://example.test"));
        assert!(!persistent_cloud("https://localhost:4000"));
        assert!(!persistent_cloud("https://attacker.test/api"));
        assert_eq!(
            desktop_account::canonical_origin(" HTTPS://EXAMPLE.test:443/ ").as_deref(),
            Some("https://example.test")
        );
    }

    #[test]
    fn resuming_the_same_origin_still_requires_the_expected_machine() {
        assert!(verify_server("known", "known").is_ok());
        assert!(verify_server("replacement", "known").is_err());
    }
}
