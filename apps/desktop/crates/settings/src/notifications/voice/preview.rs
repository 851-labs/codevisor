use super::{Player, VoicePage};
use crate::*;
use serde::Serialize;
use std::rc::Rc;

const SETTINGS: &str = "/v1/voice/settings";

#[derive(Default)]
pub(crate) struct State {
    pub(super) client: Option<Client>,
    pub(super) settings: Option<Settings>,
    pub(super) draft: Option<Entity<InputState>>,
    pub(super) player: Player,
    pub(super) error: Option<String>,
    revision: Rc<()>,
    request: Request,
}

#[derive(Default)]
enum Request {
    #[default]
    Idle,
    Loading,
    Saving {
        refresh: bool,
    },
}

enum Outcome {
    Complete,
    Refresh,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Change {
    ApiKey(String),
    Voice(String),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Settings {
    pub has_api_key: bool,
    pub voice: String,
    pub voices: Vec<VoiceOption>,
}

#[derive(Deserialize)]
pub(super) struct VoiceOption {
    pub id: String,
    pub title: String,
    pub detail: String,
}

impl State {
    pub(crate) fn new(client: Option<Client>) -> Self {
        Self {
            client: client.filter(|client| !client.is_remote()),
            ..Default::default()
        }
    }

    pub(super) fn reset(&mut self) {
        *self = Self::new(self.client.take());
    }

    fn replace_client(&mut self, client: Option<Client>) -> bool {
        let next = Self::new(client);
        if self.client.as_ref().map(Client::connection_id)
            == next.client.as_ref().map(Client::connection_id)
        {
            return false;
        }
        *self = next;
        true
    }

    fn begin(&mut self, change: Option<&Change>) -> Option<Rc<()>> {
        if let Request::Saving { refresh } = &mut self.request {
            *refresh |= change.is_none();
            return None;
        }
        self.error = None;
        self.request = match change {
            None => Request::Loading,
            Some(_) => {
                self.player.stop();
                Request::Saving { refresh: false }
            }
        };
        self.revision = Rc::new(());
        Some(self.revision.clone())
    }

    fn finish(&mut self, revision: &Rc<()>, result: Result<Settings>) -> Option<Outcome> {
        if !Rc::ptr_eq(&self.revision, revision) {
            return None;
        }
        self.revision = Rc::new(());
        let request = std::mem::take(&mut self.request);
        match result {
            Ok(settings) => self.apply(settings),
            Err(error) => {
                if matches!(request, Request::Loading) {
                    self.settings = None;
                    self.player = Player::default();
                }
                let operation = match request {
                    Request::Saving { .. } => "save Voice settings",
                    _ => "load Voice settings",
                };
                self.error = Some(action::failure(&error, operation));
            }
        }
        Some(match request {
            Request::Saving { refresh: true } => Outcome::Refresh,
            _ => Outcome::Complete,
        })
    }

    fn apply(&mut self, settings: Settings) {
        if settings.has_api_key {
            self.draft = None;
        } else {
            self.player = Player::default();
        }
        if self
            .settings
            .as_ref()
            .is_none_or(|old| old.voice != settings.voice)
            || !settings.contains(&settings.voice)
        {
            self.player.stop();
        }
        self.player.samples.retain(|id, _| settings.contains(id));
        self.settings = Some(settings);
    }

    pub(super) fn action(
        &self,
        handle: impl Fn(&mut SettingsPane, &mut Context<SettingsPane>) + 'static,
    ) -> Action {
        let revision = self.revision.clone();
        Action::new(move |pane, cx| {
            if Rc::ptr_eq(&pane.voice.revision, &revision)
                && pane.current_tab() == SettingsTab::Voice
            {
                handle(pane, cx);
            }
        })
    }

    pub(crate) fn saving(&self) -> bool {
        matches!(self.request, Request::Saving { .. })
    }

    pub(super) fn can_preview(&self, voice: &str) -> bool {
        !self.saving()
            && self.settings.as_ref().is_some_and(|settings| {
                settings.has_api_key && settings.voice == voice && settings.contains(voice)
            })
    }
}

impl Settings {
    fn contains(&self, voice: &str) -> bool {
        self.voices.iter().any(|option| option.id == voice)
    }
}

impl SettingsPane {
    pub fn set_voice_client(&mut self, client: Option<Client>, cx: &mut Context<Self>) {
        if self.machine.is_none() {
            return;
        }
        if self.voice.replace_client(client) && self.current_tab() == SettingsTab::Voice {
            self.reload(cx);
        }
    }

    pub(crate) fn reload_voice(&mut self, cx: &mut Context<Self>) {
        if self.voice.client.is_none() {
            self.loading = None;
        }
        self.screen = Some(Box::new(VoicePage));
        self.request_voice(None, cx);
        cx.notify();
    }

    pub(super) fn mount_voice_input(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.voice.client.is_none()
            || self.voice.draft.is_some()
            || self.voice.settings.as_ref().is_some_and(|s| s.has_api_key)
        {
            return;
        }
        let draft = cx.new(|cx| {
            InputState::new(window, cx)
                .masked(true)
                .autocorrect(false)
                .placeholder("Paste key")
        });
        cx.subscribe(&draft, |pane, field, event, cx| {
            if pane.voice.draft.as_ref() != Some(&field) {
                return;
            }
            match event {
                InputEvent::PressEnter { .. } => pane.save_voice_key(cx),
                InputEvent::Change => cx.notify(),
                _ => (),
            }
        })
        .detach();
        self.voice.draft = Some(draft);
    }

    pub(super) fn save_voice_key(&mut self, cx: &mut Context<Self>) {
        if self.loading.is_some() || self.voice.settings.is_none() {
            return;
        }
        let Some(field) = &self.voice.draft else {
            return;
        };
        let Some(change) = key_change(&field.read(cx).value()) else {
            return;
        };
        self.voice.draft = None;
        self.request_voice(Some(change), cx);
    }

    pub(super) fn request_voice(&mut self, change: Option<Change>, cx: &mut Context<Self>) {
        let Some(client) = self.voice.client.clone() else {
            return;
        };
        if self.current_tab() != SettingsTab::Voice {
            return;
        }
        let Some(revision) = self.voice.begin(change.as_ref()) else {
            return;
        };
        self.error = None;
        self.loading = Some(desktop_ui::run(
            cx,
            async move {
                match change {
                    Some(body) => client.put::<Settings>(SETTINGS, &body).await,
                    None => client.get::<Settings>(SETTINGS).await,
                }
            },
            move |pane, result, cx| {
                let Some(outcome) = pane.voice.finish(&revision, result) else {
                    return;
                };
                pane.loading = None;
                if matches!(outcome, Outcome::Refresh) {
                    pane.reload_voice(cx);
                }
            },
        ));
        cx.notify();
    }
}

fn key_change(value: &str) -> Option<Change> {
    let key = value.trim();
    (!key.is_empty()).then(|| Change::ApiKey(key.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(voice: &str, key: bool) -> Settings {
        serde_json::from_value(json!({
            "voice": voice, "hasApiKey":key,
            "voices":[
                {"id":"one","title":"One","detail":"Warm"},
                {"id":"two","title":"Two","detail":"Calm"}
            ]
        }))
        .unwrap()
    }

    #[test]
    fn updates_send_only_the_selected_field_and_whitespace_never_removes_a_key() {
        assert!(key_change(" \n ").is_none());
        assert_eq!(
            json!(key_change("  example\n")),
            json!({"apiKey":"example"})
        );
        assert_eq!(json!(Change::ApiKey(String::new())), json!({"apiKey":""}));
        assert_eq!(json!(Change::Voice("one".into())), json!({"voice":"one"}));
    }

    #[test]
    fn local_connection_replacement_discards_state_and_revokes_old_requests() {
        let local = || Client::new("http://127.0.0.1:4001", None).unwrap();
        let remote = Client::new("https://remote.example.test", None).unwrap();
        let client = local();
        let mut state = State::new(Some(client.clone()));
        state.apply(settings("one", true));
        let revision = state.begin(None).unwrap();
        assert!(!state.replace_client(Some(client)));
        assert!(state.can_preview("one"));
        assert!(state.replace_client(Some(local())));
        assert!(state.finish(&revision, Ok(settings("one", true))).is_none());
        assert!(state.settings.is_none());
        assert!(state.replace_client(Some(remote)));
        assert!(state.client.is_none());
    }

    #[test]
    fn older_loads_cannot_overwrite_a_save_and_sync_refresh_waits_for_it() {
        let mut state = State::default();
        let first = state.begin(None).unwrap();
        let write = state.begin(Some(&Change::Voice("two".into()))).unwrap();
        assert!(state.begin(None).is_none());
        assert!(state.finish(&first, Ok(settings("one", true))).is_none());
        assert!(state.saving());
        assert!(matches!(
            state.finish(&write, Ok(settings("two", true))),
            Some(Outcome::Refresh)
        ));
        assert!(state.can_preview("two"));
        assert!(!state.can_preview("one"));
        assert!(!state.saving());
    }

    #[test]
    fn closing_the_page_revokes_in_flight_saves_and_drops_the_preview_cache() {
        let mut state = State::default();
        state.apply(settings("one", true));
        state
            .player
            .samples
            .insert("one".into(), b"marker".as_slice().into());
        state.player.toggle("one", |_, _| Task::ready(()));
        let save = state.begin(Some(&Change::Voice("two".into()))).unwrap();
        assert!(state.player.active.is_none());
        state.reset();
        assert!(state.finish(&save, Ok(settings("two", true))).is_none());
        assert!(state.settings.is_none());
        assert!(state.player.samples.is_empty());
        assert!(!state.saving());
    }

    #[test]
    fn sync_preserves_playback_until_the_voice_changes_or_the_key_disappears() {
        let mut state = State::default();
        state.apply(settings("one", true));
        state.player.toggle("one", |_, _| Task::ready(()));
        state.apply(settings("one", true));
        assert!(state.player.active.is_some());
        state.apply(settings("two", true));
        assert!(state.player.active.is_none());
        state
            .player
            .samples
            .insert("two".into(), b"marker".as_slice().into());
        state.player.toggle("two", |_, _| Task::ready(()));
        state.apply(settings("two", false));
        assert!(!state.can_preview("two"));
        assert!(state.player.active.is_none());
        assert!(state.player.samples.is_empty());
    }
}
