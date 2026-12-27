mod values;

use super::{Client, Desk, Profile, ServerState};
use desktop_chat::model_picker::ModelPreferences;
use desktop_core::preferences::{PreferenceSync, Preferences};
use desktop_projects::ProjectPreferences;
use gpui::{App, Context, Entity, Task};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use values::{Incoming, Values};

const SYNC_NOTICE: &str = "Couldn’t sync preferences. Select Refresh to try again.";

pub(super) struct Replica {
    sync: PreferenceSync,
    local: Values,
    known: Preferences,
    loaded: bool,
    fetch: bool,
    job: Option<Task<()>>,
}

impl Replica {
    pub fn start(
        client: &Client,
        state: &mut ServerState,
        profile: &Entity<Profile>,
        cx: &mut Context<Desk>,
    ) -> Option<Self> {
        let existing = profile
            .read(cx)
            .preferences
            .preference_device
            .filter(|id| !id.is_nil());
        let device = existing.unwrap_or_else(Uuid::new_v4);
        let sync = PreferenceSync::for_local(client, device).ok()?;
        state.preference_edits.bind(device);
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
        self.sync_preferences(true, cx);
        self.refresh_palette_workspaces(cx);
        cx.emit(super::fleet::PeerUpdate::Sidebar);
    }

    fn save_favorites(&mut self, cx: &mut Context<Self>) {
        if self.record_preferences(favorites(cx), cx) {
            self.sync_preferences(true, cx);
        }
    }

    fn record_preferences(&mut self, local: Values, cx: &mut Context<Self>) -> bool {
        let Some(replica) = &mut self.replica else {
            return false;
        };
        match replica
            .local
            .record(local, &replica.known, &mut self.state.preference_edits)
        {
            Ok(changed) => changed,
            Err(_) => {
                self.notice =
                    Some("These preferences are too large to sync. They’re saved locally.".into());
                cx.notify();
                true
            }
        }
    }

    pub(super) fn refresh_preferences(&mut self, cx: &mut Context<Self>) {
        if let Some(replica) = &mut self.replica {
            replica.fetch = true;
            self.sync_preferences(false, cx);
        }
    }

    fn sync_preferences(&mut self, persist: bool, cx: &mut Context<Self>) {
        let available = self.replica.as_ref().filter(|replica| {
            !self.loading
                && self.offline.is_none()
                && replica.job.is_none()
                && (replica.fetch || !self.state.preference_edits.is_empty())
        });
        let changes = if available.is_some_and(|replica| replica.loaded) {
            self.state.preference_edits.begin()
        } else {
            None
        };
        let start = available.is_some();
        let saving = changes.is_some();
        if persist || saving {
            self.save(cx);
        }
        let Some(replica) = self.replica.as_mut().filter(|_| start) else {
            return;
        };
        replica.fetch = false;
        let sync = replica.sync.clone();
        let checkpoint = changes.map(|edits| (edits, self.profile.read(cx).flush()));
        let ready = ModelPreferences::ready(cx);
        replica.job = Some(desktop_ui::run(
            cx,
            async move {
                ready.await;
                let Some((changes, checkpoint)) = checkpoint else {
                    return sync.load().await;
                };
                checkpoint.await?;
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
                        let settled = if saving {
                            this.state.preference_edits.acknowledge();
                            true
                        } else {
                            this.state.preference_edits.reconcile(&replica.known)
                        };
                        if this.state.preference_edits.is_empty()
                            && this.notice.as_deref() == Some(SYNC_NOTICE)
                        {
                            this.notice = None;
                            cx.notify();
                        }
                        this.adopt_preferences(settled, cx);
                    }
                    Err(_) => {
                        replica.loaded = false;
                        if !this.state.preference_edits.is_empty() {
                            this.notice = Some(SYNC_NOTICE.into());
                            cx.notify();
                        }
                    }
                }
            },
        ));
    }

    fn adopt_preferences(&mut self, settled: bool, cx: &mut Context<Self>) {
        let Some(replica) = &mut self.replica else {
            return;
        };
        let edits = self.state.preference_edits.clone();
        let remote = Incoming {
            document: &replica.known,
            edits: &edits,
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
        let changed = replica.local != local;
        if changed {
            replica.local = local;
            self.refresh_palette_workspaces(cx);
            cx.emit(super::fleet::PeerUpdate::Sidebar);
            cx.notify();
        }
        self.sync_preferences(changed || settled, cx);
        self.unpin_archived(cx);
    }
}
