mod files;

use std::sync::Arc;

use gpui::{App, AppContext, Context, Global, Subscription, Task, TextSystem};
use gpui_component::Theme;

use crate::{TerminalPane, engine::Command, paint::TerminalFont, settings::Settings};

struct SharedConfig {
    revision: u64,
    state: State,
}

enum State {
    Loading { _task: Task<()> },
    Ready(Resolved),
}

#[derive(Clone)]
struct Resolved {
    settings: Arc<Settings>,
    font: TerminalFont,
}

impl Global for SharedConfig {}

pub fn reload_ghostty_config(cx: &mut App) {
    if let Some(config) = cx.try_global::<SharedConfig>() {
        load(config.revision + 1, cx);
    }
}

pub(super) fn subscribe(cx: &mut Context<TerminalPane>) -> Subscription {
    if !cx.has_global::<SharedConfig>() {
        observe_appearance(cx);
        load(1, cx);
    }
    cx.observe_global::<SharedConfig>(TerminalPane::sync_ghostty_config)
}

fn observe_appearance(cx: &mut App) {
    let mut dark = dark_appearance(cx);
    cx.observe_global::<Theme>(move |cx| {
        let next = dark_appearance(cx);
        if next != dark {
            dark = next;
            reload_ghostty_config(cx);
        }
    })
    .detach();
}

fn dark_appearance(cx: &App) -> bool {
    cx.try_global::<Theme>().is_some_and(Theme::is_dark)
}

fn load(revision: u64, cx: &mut App) {
    let directories = files::directories(cx.is_test());
    let default = cx.global::<TerminalFont>().clone();
    let state = if directories.is_empty() {
        State::Ready(Resolved {
            settings: Arc::default(),
            font: default,
        })
    } else {
        let dark = dark_appearance(cx);
        let system = cx.text_system().clone();
        let read = cx.background_spawn(async move {
            Resolved::new(files::load(&directories, dark), &default, &system)
        });
        let task = cx.spawn(async move |cx| {
            let config = read.await;
            cx.update(|cx| {
                cx.global_mut::<SharedConfig>().finish(revision, config);
            });
        });
        State::Loading { _task: task }
    };
    cx.set_global(SharedConfig { revision, state });
}

impl SharedConfig {
    fn finish(&mut self, revision: u64, config: Resolved) {
        if self.revision == revision && matches!(self.state, State::Loading { .. }) {
            self.state = State::Ready(config);
        }
    }

    fn changed_since(&self, revision: Option<u64>) -> Option<Resolved> {
        match &self.state {
            State::Ready(config) if revision != Some(self.revision) => Some(config.clone()),
            _ => None,
        }
    }
}

impl Resolved {
    fn new(settings: Settings, default: &TerminalFont, system: &TextSystem) -> Self {
        let font = default.configured(&settings.font_families, system);
        Self {
            settings: Arc::new(settings),
            font,
        }
    }
}

impl TerminalPane {
    pub fn apply_ghostty_config(&mut self, contents: &str, cx: &mut Context<Self>) {
        let config = Resolved::new(Settings::parse(contents), cx.global(), cx.text_system());
        self.apply_config(config, cx);
    }

    pub(super) fn sync_ghostty_config(&mut self, cx: &mut Context<Self>) {
        let shared = cx.global::<SharedConfig>();
        if let Some(config) = shared.changed_since(self.config_revision) {
            self.apply_config(config, cx);
        }
    }

    fn apply_config(&mut self, config: Resolved, cx: &mut Context<Self>) {
        self.keyboard.cancel_sequence();
        let revision = cx.global::<SharedConfig>().revision;
        let first = self.config_revision.replace(revision).is_none();
        if !first && self.settings == config.settings && self.font.face == config.font.face {
            return;
        }
        if self.settings.clipboard_read != config.settings.clipboard_read
            || self.settings.clipboard_write != config.settings.clipboard_write
        {
            self.clipboard_prompt = None;
        }
        self.font = config.font;
        self.settings = config.settings;
        self.command(Command::Configure(self.settings.clone()));
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_in_flight_load_serves_new_panes_but_cannot_replace_a_more_recent_manual_choice() {
        let mut shared = SharedConfig {
            revision: 2,
            state: State::Loading {
                _task: Task::ready(()),
            },
        };
        let existing = Some(1);
        let manual = Some(shared.revision);
        assert!(shared.changed_since(None).is_none());
        assert!(shared.changed_since(existing).is_none());

        let resolved = |contents| Resolved {
            settings: Settings::parse(contents).into(),
            font: TerminalFont {
                face: Default::default(),
                metrics: Default::default(),
            },
        };
        shared.finish(1, resolved("clipboard-write=allow"));
        assert!(shared.changed_since(None).is_none());
        shared.finish(2, resolved("clipboard-write=deny"));
        shared.finish(1, resolved("clipboard-write=allow"));
        shared.finish(2, resolved("clipboard-write=allow"));
        let new_pane = shared.changed_since(None).unwrap();
        let live_pane = shared.changed_since(existing).unwrap();
        assert_eq!(
            live_pane.settings.clipboard_write,
            crate::settings::ClipboardWrite::Deny
        );
        assert!(Arc::ptr_eq(&new_pane.settings, &live_pane.settings));
        assert!(shared.changed_since(manual).is_none());
    }
}
