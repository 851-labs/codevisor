use super::{
    Phase, VoicePage,
    preview::{Change, Settings, VoiceOption},
};
use crate::*;
use gpui_component::{button::Button, input::Input, spinner::Spinner};
use gpui_kit_assets::IconName;

impl Screen for VoicePage {
    fn body(&self, ui: &Ui) -> Div {
        let state = &ui.pane.voice;
        if state.client.is_none() {
            return ui.empty("Connect to the local Codevisor server to manage Voice.");
        }
        let error = state.error.as_ref().or(state.player.error.as_ref());
        let retry = state.settings.is_none() && !ui.busy();
        ui.stack()
            .child(api_key(ui))
            .when_some(state.settings.as_ref(), |stack, settings| {
                stack.child(calls(settings, ui))
            })
            .when_some(error, |stack, error| stack.child(warning(ui, error)))
            .when(retry, |stack| {
                stack.child(ui.actions().child(ui.button(
                    "retry-voice",
                    "Try Again",
                    Action::new(SettingsPane::refresh),
                )))
            })
    }
}

fn warning(ui: &Ui, error: &str) -> Div {
    let warning = row()
        .id("voice-error")
        .gap(px(8.))
        .role(gpui::Role::Alert)
        .aria_label(error.to_owned())
        .child(icon(IconName::TriangleAlert, 16.).text_color(ui.cx.theme().muted_foreground))
        .child(ui.note(error.to_owned()));
    ui.section("", vec![div().child(warning)])
}

fn api_key(ui: &Ui) -> Div {
    let state = &ui.pane.voice;
    let rows = if state
        .settings
        .as_ref()
        .is_some_and(|settings| settings.has_api_key)
    {
        let remove =
            state.action(|pane, cx| pane.request_voice(Some(Change::ApiKey(String::new())), cx));
        vec![
            ui.line("API key", "")
                .child(ui.note("Saved"))
                .child(ui.button("remove-key", "Remove", remove).danger()),
        ]
    } else if let Some(field) = &state.draft {
        let empty = field.read(ui.cx).value().trim().is_empty();
        let disabled = state.settings.is_none() || state.saving();
        let input = Input::new(field)
            .small()
            .aria_label("API key")
            .disabled(disabled);
        let save = state.action(SettingsPane::save_voice_key);
        vec![
            ui.line("API key", "")
                .child(div().flex_1().min_w_0().child(input)),
            ui.actions().child(
                ui.button("voice-key", "Save", save)
                    .disabled(disabled || ui.busy() || empty),
            ),
        ]
    } else {
        Vec::new()
    };
    ui.section("OpenAI", rows).child(ui.note("Calls use OpenAI's voice model and are billed to this key by the minute. The key is shared with your other machines."))
}

fn calls(settings: &Settings, ui: &Ui) -> Div {
    let label = |voice: &VoiceOption| format!("{} ({})", voice.title, voice.detail);
    let selected = settings
        .voices
        .iter()
        .find(|voice| voice.id == settings.voice)
        .map(label)
        .unwrap_or_else(|| settings.voice.clone());
    let items = settings
        .voices
        .iter()
        .map(|voice| {
            let id = voice.id.clone();
            let select = ui.pane.voice.action(move |pane, cx| {
                pane.request_voice(Some(Change::Voice(id.clone())), cx);
            });
            (label(voice), voice.id == settings.voice, select)
        })
        .collect();
    let picker = ui.named_menu("voice-picker", selected, "Voice", items);
    let voice = ui.line("Voice", "How a bot sounds on a call. Press play to hear it. A change applies from the next call.")
        .child(row().gap(px(8.)).child(picker).child(preview_button(&settings.voice, ui)));
    ui.section("Calls", vec![voice])
}

fn preview_button(voice: &str, ui: &Ui) -> Button {
    let state = &ui.pane.voice;
    let phase = state.player.phase(voice);
    let title = if phase.is_some() {
        "Stop"
    } else {
        "Hear this voice"
    };
    let toggle = notifications::preview(voice.to_owned());
    let action = state.action(move |pane, cx| toggle.invoke(pane, cx));
    let button = Button::new("voice-preview")
        .small()
        .compact()
        .tooltip(title)
        .accessibility_label(title)
        .disabled(!state.can_preview(voice))
        .on_click(
            ui.cx
                .listener(move |pane, _, _, cx| action.invoke(pane, cx)),
        );
    let glyph = match phase {
        Some(Phase::Loading) => Spinner::new().small().into_any_element(),
        Some(Phase::Playing) => div()
            .size(px(11.))
            .rounded(px(1.))
            .bg(ui.cx.theme().foreground)
            .into_any_element(),
        None => icon(IconName::Play, 16.).into_any_element(),
    };
    button.child(row().size(px(16.)).justify_center().child(glyph))
}
