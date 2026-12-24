mod audio;
pub(crate) mod preview;
#[cfg(test)]
mod tests;
mod view;

use crate::*;
use std::{collections::HashMap, rc::Rc, sync::Arc};

struct VoicePage;

type Sample = Arc<[u8]>;
type Turn = Rc<str>;

#[derive(Default)]
struct Player {
    samples: HashMap<String, Sample>,
    active: Option<Playback>,
    error: Option<String>,
}

struct Playback {
    turn: Turn,
    phase: Phase,
    _task: Task<()>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Loading,
    Playing,
}

pub(crate) fn preview(voice: String) -> Action {
    Action::new(move |pane, cx| {
        if pane.current_tab() != SettingsTab::Voice || !pane.voice.can_preview(&voice) {
            return;
        }
        let Some(client) = pane.voice.client.clone() else {
            return;
        };
        pane.voice.player.toggle(&voice, |turn, sample| {
            if let Some(sample) = sample {
                return play(turn, sample, cx);
            }
            let id = turn.to_string();
            desktop_ui::run(cx, audio::fetch(client, id), move |pane, result, cx| {
                pane.voice
                    .player
                    .received(turn, result, |turn, sample| play(turn, sample, cx));
            })
        });
    })
}

fn play(turn: Turn, sample: Sample, cx: &mut Context<SettingsPane>) -> Task<()> {
    desktop_ui::run(cx, audio::play(sample), move |pane, result, _| {
        pane.voice.player.finished(&turn, result);
    })
}

impl SettingsPane {
    pub(crate) fn mount_voice(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let pane = cx.weak_entity();
        window.use_keyed_state(("voice-presence", cx.entity_id()), cx, |_, cx| {
            cx.on_release(move |_: &mut (), cx| {
                let _ = pane.update(cx, SettingsPane::stop_voice_preview);
            })
            .detach();
        });
        self.mount_voice_input(window, cx);
    }

    pub(crate) fn leave_voice(&mut self) {
        if self.voice.saving()
            && let Some(save) = self.loading.take()
        {
            save.detach();
        }
        self.voice.reset();
    }

    pub fn stop_voice_preview(&mut self, cx: &mut Context<Self>) {
        if self.voice.player.active.is_some() {
            self.voice.player.stop();
            cx.notify();
        }
    }
}

impl Player {
    fn phase(&self, voice: &str) -> Option<Phase> {
        self.active
            .as_ref()
            .filter(|active| &*active.turn == voice)
            .map(|active| active.phase)
    }

    fn toggle(&mut self, voice: &str, start: impl FnOnce(Turn, Option<Sample>) -> Task<()>) {
        let stopping = self.phase(voice).is_some();
        self.stop();
        if stopping {
            return;
        }
        let turn = Turn::from(voice);
        let sample = self.samples.get(voice).cloned();
        self.active = Some(Playback {
            phase: if sample.is_some() {
                Phase::Playing
            } else {
                Phase::Loading
            },
            _task: start(turn.clone(), sample),
            turn,
        });
    }

    fn received(
        &mut self,
        turn: Turn,
        result: Result<Sample>,
        play: impl FnOnce(Turn, Sample) -> Task<()>,
    ) {
        let Some(active) = self
            .active
            .as_mut()
            .filter(|active| active.phase == Phase::Loading && Rc::ptr_eq(&active.turn, &turn))
        else {
            return;
        };
        match result {
            Ok(sample) => {
                self.samples.insert(turn.to_string(), sample.clone());
                active.phase = Phase::Playing;
                active._task = play(turn, sample);
            }
            Err(error) => {
                self.stop();
                self.error = Some(audio::failure(&error));
            }
        }
    }

    fn finished(&mut self, turn: &Turn, result: Result<()>) {
        if self
            .active
            .as_ref()
            .is_some_and(|active| active.phase == Phase::Playing && Rc::ptr_eq(&active.turn, turn))
        {
            self.stop();
            if result.is_err() {
                self.error = Some(
                    "Couldn’t play the voice sample. Check your audio output and try again.".into(),
                );
            }
        }
    }

    fn stop(&mut self) {
        self.active = None;
        self.error = None;
    }
}
