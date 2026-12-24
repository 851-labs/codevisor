use super::*;
use crate::profile::{Removal, Replacement, SavedServer};
use anyhow::{Context as _, Result, ensure};
use desktop_credentials::Kind;

pub(super) enum Persistence {
    Temporary,
    Save(Option<String>),
    Resume(SavedServer),
}

fn can_remember(client: &Client, token: bool) -> bool {
    !client.is_relayed()
        && (!token || !client.is_remote() || client.base_url().starts_with("https://"))
}

use desktop_account::persistent_origin as persistent_cloud;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Discovery {
    server_id: String,
    machine_id: String,
}

fn verify_server(machine_id: &str, instance: Option<&str>, expected: &SavedServer) -> Result<()> {
    ensure!(
        machine_id == expected.machine_id
            && instance.is_some_and(|id| {
                !id.trim().is_empty() && expected.instance_id.as_deref().is_none_or(|old| old == id)
            }),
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
            Persistence::Resume(saved) => {
                verify_server(&machine.id, machine.machine_id.as_deref(), &saved)?;
                if saved.instance_id.is_some() {
                    use crate::profile::sidebar::{Owner, Route};
                    let owner = Owner::new(machine, Route::Direct(client.base_url().to_owned()));
                    self.profile.update(cx, |profile, _| {
                        if owner.adopt_legacy(&mut profile.preferences) {
                            profile.save();
                        }
                    });
                } else {
                    self.profile.update(cx, |profile, _| {
                        if let Some(record) =
                            profile.preferences.remembered.get_mut(client.base_url())
                        {
                            record.instance_id.clone_from(&machine.machine_id);
                            profile.save();
                        }
                    });
                }
                return Ok(());
            }
            Persistence::Save(token) => token,
        };
        if !can_remember(client, token.is_some()) {
            self.warning = Some(
                "Connected for this session. Saving a remote server token requires HTTPS.".into(),
            );
            return Ok(());
        }
        let origin = client.base_url().to_owned();
        let saved = SavedServer {
            name: machine.name.clone(),
            machine_id: machine.id.clone(),
            instance_id: machine.machine_id.clone(),
            needs_token: token.is_some(),
        };
        if let Some(token) = token {
            let change = self.profile.update(cx, |profile, _| {
                let change = profile.preferences.replace_token(origin, saved);
                profile.save();
                change
            });
            self.save_credential(change, token, cx);
        } else {
            let delete = self.profile.update(cx, |profile, _| {
                let old_token = profile.preferences.forget_direct(&origin);
                profile.preferences.remembered.insert(origin.clone(), saved);
                profile.save();
                old_token
            });
            if delete {
                self.delete_credential(Kind::Direct, origin, cx);
            }
        }
        Ok(())
    }

    fn save_credential(&self, change: Replacement, secret: String, cx: &mut Context<Self>) {
        let save = self
            .profile
            .read(cx)
            .credentials
            .save(change.clone(), secret);
        desktop_ui::run(cx, save, move |this, result, cx| {
            let current = this.profile.update(cx, |profile, _| {
                let current = change.commit(&mut profile.preferences, result.is_ok());
                if current {
                    profile.save();
                }
                current
            });
            if current && result.is_err() {
                this.warning = Some("Connected for this session. Your system credential store could not save the new token.".into());
            }
        }).detach();
    }

    pub(super) fn retry_deletions(&self, cx: &mut Context<Self>) {
        let removals = self
            .profile
            .read(cx)
            .preferences
            .pending_credentials
            .removals()
            .collect::<Vec<_>>();
        for (kind, origin) in removals {
            self.delete_credential(kind, origin, cx);
        }
    }

    fn delete_credential(&self, kind: Kind, origin: String, cx: &mut Context<Self>) {
        let profile = self.profile.read(cx);
        let Some(version) = profile
            .preferences
            .pending_credentials
            .deletion(kind, &origin)
        else {
            return;
        };
        let delete = profile.credentials.forget(kind, origin.clone());
        desktop_ui::run(cx, delete, move |this, result, cx| {
            if this.resetting || this.profile.read(cx).preferences.pending_credentials.deletion(kind,&origin)!=Some(version){
                return;
            }
            match result{
                Ok(Removal::Deleted)=>{
                    this.profile.update(cx,|profile,_|{
                        if profile.preferences.pending_credentials.acknowledge(kind,&origin,version){
                            profile.save();
                        }
                    });
                }
                Ok(Removal::Pending)=>{
                    this.warning=Some("Could not delete a saved credential. Codevisor Rust Alpha will retry on the next launch.".into());
                }
                Err(_)=>{
                    this.profile.read(cx).save();
                    this.warning=Some("Couldn’t remove the saved login or confirm the change on disk. This login may return after restarting. Check your profile folder and system credential store.".into());
                }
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
        let expected = saved.clone();
        let client = async move {
            let token = if let Some(read) = read {
                let endpoint = Client::new(&origin, None)?;
                ensure!(
                    can_remember(&endpoint, true),
                    "Saved tokens require HTTPS for remote servers."
                );
                let report: Discovery = endpoint.get("/v1/discovery").await?;
                verify_server(&report.server_id, Some(&report.machine_id), &expected)?;
                Some(
                    read.await?
                        .context("No saved token. Connect again to update it.")?,
                )
            } else {
                None
            };
            Client::new(&origin, token)
        };
        self.start_connection(client, None, Persistence::Resume(saved), w, cx);
        true
    }

    fn forget_server(&mut self, origin: &str, cx: &mut Context<Self>) {
        self.connecting = None;
        let removed = self.profile.update(cx, |p, _| {
            if p.preferences.last_server.as_deref() == Some(origin) {
                p.preferences.last_server = None;
            }
            p.preferences.sidebar.forget_direct(origin);
            let saved = p.preferences.forget_direct(origin);
            p.save();
            saved
        });
        if removed {
            self.delete_credential(Kind::Direct, origin.into(), cx);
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
        self.restoring_cloud = Some(run_in(w, cx, get, move |this, result, w, cx| {
            this.restoring_cloud = None;
            if this.resetting
                || this.cloud.is_some()
                || this.profile.read(cx).preferences.cloud_origin.as_deref() != Some(&origin)
            {
                return;
            }
            match result {
                Ok(Some(token)) => {
                    this.prepare_account(w, cx);
                    if let Some(account) = &this.account {
                        account.update(cx, |view, cx| view.restore_token(token, cx));
                    }
                }
                Ok(None) => this.forget_cloud(cx),
                Err(_) => this.warning = Some(
                    "Could not read the saved Codevisor Cloud session. Sign in again to reconnect."
                        .into(),
                ),
            }
            this.restore_selection(w, cx);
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
        let (change, previous) = self.profile.update(cx, |profile, _| {
            let change = profile.preferences.replace_cloud(discovery);
            profile.save();
            change
        });
        if let Some(previous) = previous {
            self.delete_credential(Kind::Cloud, previous, cx);
        }
        self.save_credential(change, token.into(), cx);
    }

    pub(super) fn forget_cloud(&mut self, cx: &mut Context<Self>) {
        self.restoring_cloud = None;
        let Some(origin) = Self::cloud_origin() else {
            return;
        };
        if self.profile.read(cx).preferences.cloud_credential() != Some(origin.as_str()) {
            return;
        }
        let old = self.profile.update(cx, |p, _| {
            let old = p.preferences.forget_cloud();
            p.save();
            old
        });
        if let Some(old) = old {
            self.delete_credential(Kind::Cloud, old, cx);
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
        let mut expected = SavedServer {
            name: "A".into(),
            machine_id: "known".into(),
            instance_id: None,
            needs_token: true,
        };
        assert!(verify_server("known", Some("original"), &expected).is_ok());
        assert!(verify_server("known", None, &expected).is_err());
        assert!(verify_server("replacement", Some("original"), &expected).is_err());
        expected.instance_id = Some("original".into());
        assert!(verify_server("known", Some("original"), &expected).is_ok());
        assert!(verify_server("known", Some("replacement"), &expected).is_err());
    }
}
