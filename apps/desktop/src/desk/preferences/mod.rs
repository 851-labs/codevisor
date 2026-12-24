mod values;

use super::{Client, Desk, Profile, ServerState};
use desktop_chat::model_picker::ModelPreferences;
use desktop_core::preferences::{Changes, PreferenceSync, Preferences};
use desktop_projects::ProjectPreferences;
use gpui::{App, Context, Entity, Task};
use std::{
    mem,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;
use values::{Incoming, Values};

pub(super) struct Replica {
    sync: PreferenceSync,
    local: Values,
    known: Preferences,
    edits: Changes,
    loaded: bool,
    fetch: bool,
    job: Option<Task<()>>,
}

impl Replica {
    pub fn start(
        client: &Client,
        state: &ServerState,
        profile: &Entity<Profile>,
        cx: &mut Context<Desk>,
    ) -> Option<Self> {
        let origin = std::env::var("CODEVISOR_DESKTOP_DEVELOPMENT_ORIGIN").ok()?;
        let existing = profile
            .read(cx)
            .preferences
            .preference_device
            .filter(|id| !id.is_nil());
        let device = existing.unwrap_or_else(Uuid::new_v4);
        let sync = PreferenceSync::for_development(client, &origin, device).ok()?;
        if existing.is_none() {
            profile.update(cx, |profile, _| {
                profile.preferences.preference_device = Some(device);
                profile.save();
            });
        }
        cx.observe_global::<ProjectPreferences>(Desk::save_favorites)
            .detach();
        cx.observe_global::<ModelPreferences>(Desk::save_favorites)
            .detach();
        let mut local = favorites(cx);
        local.sidebar(state);
        Some(Self {
            sync,
            local,
            known: Preferences::default(),
            edits: Changes::default(),
            loaded: false,
            fetch: true,
            job: None,
        })
    }
}

fn favorites(cx: &App) -> Values {
    let mut values = Values::default();
    values.favorites(
        &cx.global::<ProjectPreferences>().favorites,
        cx.try_global::<ModelPreferences>()
            .and_then(ModelPreferences::favorites),
    );
    values
}

impl Desk {
    pub(super) fn save_sidebar(&mut self, cx: &mut Context<Self>) {
        if self.replica.is_some() {
            let mut values = Values::default();
            values.sidebar(&self.state);
            self.record_preferences(values, cx);
        }
        self.save(cx);
        cx.emit(super::fleet::PeerUpdate::Sidebar);
    }

    fn save_favorites(&mut self, cx: &mut Context<Self>) {
        self.record_preferences(favorites(cx), cx);
    }

    fn record_preferences(&mut self, local: Values, cx: &mut Context<Self>) {
        let Some(replica) = &mut self.replica else {
            return;
        };
        if replica
            .local
            .record(local, &replica.known, &mut replica.edits)
            .is_err()
        {
            self.notice =
                Some("These preferences are too large to sync. They’re saved locally.".into());
            cx.notify();
        }
        if !replica.edits.is_empty() {
            self.sync_preferences(cx);
        }
    }

    pub(super) fn refresh_preferences(&mut self, cx: &mut Context<Self>) {
        if let Some(replica) = &mut self.replica {
            replica.fetch = true;
            self.sync_preferences(cx);
        }
    }

    fn sync_preferences(&mut self, cx: &mut Context<Self>) {
        let Some(replica) = &mut self.replica else {
            return;
        };
        if self.loading
            || self.offline.is_some()
            || replica.job.is_some()
            || (!replica.fetch && replica.edits.is_empty())
        {
            return;
        }
        replica.fetch = false;
        let sync = replica.sync.clone();
        let changes = if replica.loaded {
            mem::take(&mut replica.edits)
        } else {
            Changes::default()
        };
        let retry = changes.clone();
        let ready = ModelPreferences::ready(cx);
        replica.job = Some(desktop_ui::run(
            cx,
            async move {
                ready.await;
                if changes.is_empty() {
                    return sync.load().await;
                }
                let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as i64;
                sync.save(&changes, now)
                    .await?
                    .ok_or_else(|| anyhow::anyhow!("Empty preference update"))
            },
            move |this, result, cx| {
                let Some(replica) = &mut this.replica else {
                    return;
                };
                replica.job = None;
                match result {
                    Ok(document) => {
                        replica.loaded = true;
                        replica.known.merge(document);
                        this.adopt_preferences(cx);
                        this.sync_preferences(cx);
                    }
                    Err(_) => {
                        let mut edits = retry;
                        edits.append(mem::take(&mut replica.edits));
                        replica.edits = edits;
                        if !replica.edits.is_empty() {
                            this.notice = Some(
                                "Preferences saved locally. Sync will retry after reconnecting."
                                    .into(),
                            );
                        }
                    }
                }
            },
        ));
    }

    fn adopt_preferences(&mut self, cx: &mut Context<Self>) {
        let Some(replica) = &mut self.replica else {
            return;
        };
        let remote = Incoming {
            document: &replica.known,
            edits: &replica.edits,
        };
        remote.apply(&mut self.state);
        if let Some(projects) = remote.list(values::PROJECTS)
            && cx.global::<ProjectPreferences>().favorites != projects
        {
            cx.global_mut::<ProjectPreferences>().favorites = projects;
        }
        if let Some(models) = remote.models()
            && let Some(current) = cx
                .try_global::<ModelPreferences>()
                .and_then(ModelPreferences::favorites)
            && current != models
        {
            cx.global_mut::<ModelPreferences>().set_favorites(models);
        }
        let mut local = favorites(cx);
        local.sidebar(&self.state);
        if replica.local != local {
            replica.local = local;
            cx.emit(super::fleet::PeerUpdate::Sidebar);
            self.save(cx);
            cx.notify();
        }
        self.unpin_archived(cx);
    }
}
