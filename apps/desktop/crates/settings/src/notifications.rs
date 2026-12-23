use super::*;
use anyhow::ensure;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::path::{Path, PathBuf};
use tokio::process::Command;

pub(super) fn default_sound() -> &'static str {
    if cfg!(target_os = "macos") {
        "/System/Library/Sounds/Glass.aiff"
    } else if cfg!(target_os = "windows") {
        r"C:\Windows\Media\Windows Notify System Generic.wav"
    } else {
        "/usr/share/sounds/freedesktop/stereo/complete.oga"
    }
}

struct Sounds(Vec<String>);

pub(super) async fn load() -> Result<Box<dyn Screen>> {
    let mut sounds = vec![];
    let dir = Path::new(default_sound()).parent().unwrap();
    if let Ok(mut files) = tokio::fs::read_dir(dir).await {
        while let Ok(Some(file)) = files.next_entry().await {
            let path = file.path();
            if audio(&path) {
                sounds.push(path.to_string_lossy().into_owned());
            }
        }
    }
    sounds.sort();
    Ok(Box::new(Sounds(sounds)))
}

fn audio(path: &Path) -> bool {
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if cfg!(target_os = "windows") {
        return ext == "wav";
    }
    matches!(
        ext.as_str(),
        "wav" | "aiff" | "aif" | "oga" | "ogg" | "flac" | "au" | "caf"
    ) || cfg!(target_os = "macos") && matches!(ext.as_str(), "mp3" | "m4a")
}

fn name(path: &str) -> String {
    Path::new(path)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

async fn play(path: &Path) -> Result<()> {
    ensure!(
        audio(path) && path.is_absolute() && tokio::fs::metadata(path).await?.is_file(),
        "Invalid audio"
    );
    let mut command = if cfg!(target_os = "macos") {
        let mut player = Command::new("/usr/bin/afplay");
        player.arg(path);
        player
    } else if cfg!(target_os = "windows") {
        let mut player = Command::new("powershell.exe");
        player.env("CODEVISOR_SOUND_FILE", path).args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "(New-Object System.Media.SoundPlayer $env:CODEVISOR_SOUND_FILE).PlaySync()",
        ]);
        player
    } else {
        let mut player = Command::new(if tokio::fs::try_exists("/usr/bin/pw-play").await? {
            "/usr/bin/pw-play"
        } else {
            "/usr/bin/paplay"
        });
        player.arg(path);
        player
    };
    let status = command
        .kill_on_drop(true)
        .stderr(std::process::Stdio::null())
        .status()
        .await?;
    ensure!(status.success(), "Could not play sound");
    Ok(())
}

fn sample(path: String) -> Action {
    Action::new(move |_, cx| {
        let file = PathBuf::from(&path);
        desktop_ui::run(cx, async move { play(&file).await }, |pane, result, _| {
            pane.error = result.err().map(|_| {
                "Couldn’t play this sound. Check the audio file and output device.".into()
            });
        })
        .detach();
    })
}

#[derive(Deserialize)]
struct Preview {
    audio: String,
}

pub(super) fn preview(voice: String) -> Action {
    Action::new(move |pane, cx| {
        let client = pane.client.clone();
        let body = json!({"voice":voice});
        pane.run(
            cx,
            async move {
                let response: Preview = client.post("/v1/voice/previews", &body).await?;
                let wav = STANDARD.decode(response.audio)?;
                ensure!(
                    wav.starts_with(b"RIFF") && wav.get(8..12) == Some(b"WAVE"),
                    "Invalid preview"
                );
                let file = tempfile::Builder::new()
                    .suffix(".wav")
                    .tempfile()?
                    .into_temp_path();
                tokio::fs::write(&file, wav).await?;
                play(&file).await
            },
            |_, (), _| {},
        );
    })
}

fn add_sound() -> Action {
    Action::new(|pane, cx| {
        let chosen = cx.prompt_for_paths(gpui::PathPromptOptions {
            directories: false,
            files: true,
            multiple: false,
            prompt: Some("Add Sound".into()),
        });
        pane.saving = true;
        cx.spawn(async move |weak, cx| {
            let selection = chosen.await;
            let _ = weak.update(cx, |pane, cx| {
                pane.saving = false;
                match selection {
                    Ok(Ok(Some(paths))) => {
                        if let Some(path) = paths.first() {
                            if audio(path) {
                                let path = path.to_string_lossy().into_owned();
                                if !pane.preferences.custom_sounds.contains(&path) {
                                    pane.preferences.custom_sounds.push(path.clone());
                                    pane.changed(cx);
                                }
                                sample(path).invoke(pane, cx);
                            } else {
                                pane.error =
                                    Some("Select a supported audio file, such as WAV.".into());
                            }
                        }
                    }
                    Ok(Ok(None)) => (),
                    _ => pane.error = Some("Couldn’t open the file picker.".into()),
                }
                cx.notify();
            });
        })
        .detach();
    })
}

fn remove_sound(p: &mut SettingsPreferences, path: &str) {
    p.custom_sounds.retain(|item| item != path);
    for current in [
        &mut p.chat_finished_sound_path,
        &mut p.action_required_sound_path,
    ] {
        if current == path {
            *current = default_sound().into();
        }
    }
}

impl Screen for Sounds {
    fn body(&self, ui: &Ui) -> Div {
        let p = &ui.pane.preferences;
        let on = p.notifications_enabled;
        let enabled = ui
            .line(
                "Chat notifications",
                "Get notified when a chat finishes or needs your input.",
            )
            .child(ui.toggle(
                "notify",
                "Chat notifications",
                on,
                Action::preference(|p| p.notifications_enabled = !p.notifications_enabled),
            ));
        let delivery = ui
            .line("Show notifications when Codevisor isn’t active", "")
            .child(
                ui.toggle(
                    "system",
                    "System notifications",
                    p.system_notifications_enabled,
                    Action::preference(|p| {
                        p.system_notifications_enabled = !p.system_notifications_enabled
                    }),
                )
                .disabled(!on || ui.busy()),
            );
        let play = ui.line("Play sounds", "").child(
            ui.toggle(
                "audio",
                "Play sounds",
                p.notification_sounds_enabled,
                Action::preference(|p| {
                    p.notification_sounds_enabled = !p.notification_sounds_enabled
                }),
            )
            .disabled(!on || ui.busy()),
        );
        let mut rows: Vec<_> = p
            .custom_sounds
            .iter()
            .enumerate()
            .map(|(i, path)| {
                let target = path.clone();
                let remove = Action::preference(move |p| remove_sound(p, &target)).confirm(
                    format!("Remove “{}”?", name(path)),
                    "The original audio file will be kept.",
                    "Remove",
                );
                ui.line(name(path), "")
                    .child(ui.button(format!("play-{i}"), "Play", sample(path.clone())))
                    .child(ui.button(format!("remove-{i}"), "Remove…", remove))
            })
            .collect();
        if rows.is_empty() {
            rows.push(ui.empty("No custom sounds"));
        }
        ui.stack()
            .child(ui.section("", vec![enabled]))
            .child(ui.section("Delivery", vec![delivery]))
            .child(ui.section(
                "Sounds",
                vec![play, self.picker(ui, true), self.picker(ui, false)],
            ))
            .child(
                ui.section("Custom Sounds", rows)
                    .child(
                        ui.actions()
                            .child(ui.button("add-sound", "Add Sound…", add_sound())),
                    ),
            )
            .child(ui.section(
                "Test",
                vec![row().child(ui.button(
                    "test",
                    "Send Test Notification",
                    Action::event(SettingsEvent::TestNotification),
                ))],
            ))
    }
}

impl Sounds {
    fn picker(&self, ui: &Ui, finished: bool) -> Div {
        let p = &ui.pane.preferences;
        let (title, current) = if finished {
            ("Chat finished", &p.chat_finished_sound_path)
        } else {
            ("Action required", &p.action_required_sound_path)
        };
        let active = p.notifications_enabled && p.notification_sounds_enabled;
        let mut paths = self.0.clone();
        for path in p.custom_sounds.iter().chain([current]) {
            if !paths.contains(path) {
                paths.push(path.clone());
            }
        }
        let items = paths
            .into_iter()
            .map(|path| {
                (
                    name(&path),
                    path == *current,
                    Action::preference(move |p| {
                        if finished {
                            p.chat_finished_sound_path = path.clone();
                        } else {
                            p.action_required_sound_path = path.clone();
                        }
                    }),
                )
            })
            .collect();
        ui.line(title, "")
            .when(active, |r| r.child(ui.menu(title, name(current), items)))
            .when(!active, |r| r.child(ui.note(name(current))))
            .child(
                ui.button(format!("play-{title}"), "Play", sample(current.clone()))
                    .disabled(!active || ui.busy()),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn removal_resets_only_affected_sounds() {
        let mut prefs = SettingsPreferences {
            custom_sounds: vec!["one.wav".into(), "two.wav".into()],
            chat_finished_sound_path: "one.wav".into(),
            action_required_sound_path: "two.wav".into(),
            ..Default::default()
        };
        remove_sound(&mut prefs, "one.wav");
        assert_eq!(prefs.chat_finished_sound_path, default_sound());
        assert_eq!(prefs.action_required_sound_path, "two.wav");
        assert_eq!(prefs.custom_sounds, ["two.wav"]);
    }
}
