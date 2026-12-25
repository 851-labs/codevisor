use super::*;
use gpui_component::{
    button::Button,
    menu::{DropdownMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName;
use std::path::PathBuf;

#[derive(Clone, Copy)]
pub(super) enum Alert {
    Finished,
    ActionRequired,
}

impl Alert {
    fn title(self) -> &'static str {
        match self {
            Self::Finished => "Chat finished",
            Self::ActionRequired => "Action required",
        }
    }

    fn selected(self, p: &SettingsPreferences) -> &str {
        match self {
            Self::Finished => &p.chat_finished_sound_path,
            Self::ActionRequired => &p.action_required_sound_path,
        }
    }

    fn select(self, p: &mut SettingsPreferences, path: String) -> String {
        let selected = match self {
            Self::Finished => &mut p.chat_finished_sound_path,
            Self::ActionRequired => &mut p.action_required_sound_path,
        };
        std::mem::replace(selected, path)
    }
}

pub(super) fn picker(ui: &Ui, alert: Alert, choices: Rc<catalog::Choices>) -> Div {
    let p = &ui.pane.preferences;
    let title = alert.title();
    let current = alert.selected(p).to_owned();
    let label = store::name(Path::new(&current));
    let disabled = ui.busy() || !p.notifications_enabled || !p.notification_sounds_enabled;
    let button = Button::new(title)
        .small()
        .compact()
        .label(label.clone())
        .max_w(px(235.))
        .accessibility_label(format!("{title} sound, {label}"))
        .tooltip(label)
        .dropdown_caret(true)
        .disabled(disabled);
    let play = tool(
        ui,
        format!("play-{title}"),
        IconName::CirclePlay,
        format!("Play {} sound", title.to_lowercase()),
        sample(current.clone()),
    )
    .disabled(disabled);
    let line = ui.line(title, "");
    if disabled {
        return line.child(button).child(play);
    }
    let entity = ui.cx.weak_entity();
    let menu = button.dropdown_menu_with_anchor(gpui::Anchor::TopRight, move |mut menu, _, _| {
        let item = |path: &str| {
            let entity = entity.clone();
            let target = path.to_owned();
            let selected = current == path;
            PopupMenuItem::new(store::name(Path::new(path)))
                .checked(selected)
                .on_click(move |_, _, cx| {
                    if !selected {
                        let _ = entity.update(cx, |pane, cx| {
                            pane.select_sound(alert, target.clone(), cx);
                        });
                    }
                })
        };
        if !choices.custom.is_empty() {
            menu = menu.label("System");
        }
        for sound in &choices.system {
            menu = menu.item(item(sound));
        }
        menu = menu.separator();
        if !choices.custom.is_empty() {
            menu = menu.label("Custom");
            for sound in &choices.custom {
                menu = menu.item(item(sound));
            }
        }
        let entity = entity.clone();
        menu.scrollable(true).max_h(px(300.)).item(
            PopupMenuItem::new("Add Custom Sound…").on_click(move |_, _, cx| {
                let _ = entity.update(cx, |pane, cx| add_sound(Some(alert)).invoke(pane, cx));
            }),
        )
    });
    line.child(menu).child(play)
}

pub(super) fn custom_section(ui: &Ui, sounds: &[String]) -> Div {
    let mut rows: Vec<_> = sounds
        .iter()
        .enumerate()
        .map(|(i, path)| {
            let title = store::name(Path::new(path));
            let play = tool(
                ui,
                format!("play-{i}"),
                IconName::CirclePlay,
                format!("Play {title}"),
                sample(path.clone()),
            );
            let remove = tool(
                ui,
                format!("remove-{i}"),
                IconName::Trash,
                format!("Remove {title}"),
                remove_sound(path.clone()),
            );
            row()
                .gap(px(8.))
                .child(div().flex_1().min_w_0().truncate().child(title))
                .child(play)
                .child(remove)
        })
        .collect();
    if rows.is_empty() {
        rows.push(ui.empty("No custom sounds"));
    }
    ui.section("Custom Sounds", rows).child(
        ui.actions().child(
            ui.button("add-sound", "Add Sound…", add_sound(None))
                .tooltip("Copy a sound up to five seconds long into this profile."),
        ),
    )
}

fn tool(
    ui: &Ui,
    id: String,
    icon: IconName,
    label: String,
    action: Action,
) -> desktop_ui::ActionButton {
    desktop_ui::ActionButton::new(
        gpui::SharedString::from(id),
        ui.cx
            .listener(move |pane, _, _, cx| action.invoke(pane, cx)),
    )
    .ghost()
    .icon(icon)
    .accessibility_label(label.clone())
    .tooltip(label)
    .disabled(ui.busy())
}

fn sample(path: String) -> Action {
    Action::new(move |pane, cx| pane.play_sound(&path, cx))
}

fn add_sound(target: Option<Alert>) -> Action {
    Action::new(move |pane, cx| {
        let Some(profile) = cx.try_global::<Profile>() else {
            pane.error = Some(store::UNAVAILABLE.into());
            return;
        };
        let store = profile.store.clone();
        let chosen = desktop_ui::prompt_for_paths(
            cx,
            gpui::PathPromptOptions {
                directories: false,
                files: true,
                multiple: false,
                prompt: Some("Add Sound".into()),
            },
        );
        pane.saving = true;
        pane.error = None;
        cx.spawn(async move |weak, cx| {
            let selection = chosen.await;
            let _ = weak.update(cx, |pane, cx| {
                pane.saving = false;
                match selection {
                    Ok(Ok(Some(paths))) => {
                        if let Some(path) = paths.into_iter().next() {
                            pane.import_sound(store, path, target, cx);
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

fn remove_sound(path: String) -> Action {
    let title = store::name(Path::new(&path));
    Action::new(move |pane, cx| {
        let Some(profile) = cx.try_global::<Profile>() else {
            pane.error = Some(store::UNAVAILABLE.into());
            return;
        };
        let store = profile.store.clone();
        let path = path.clone();
        pane.saving = true;
        pane.error = None;
        desktop_ui::run(
            cx,
            async move {
                store.remove(path.clone()).await?;
                Ok((store, path))
            },
            |pane, result, cx| {
                pane.saving = false;
                match result {
                    Ok((store, path)) if store.active() => {
                        forget_sound(&mut pane.preferences, &path);
                        pane.sound_changed(Some(path), cx);
                    }
                    Ok(_) => (),
                    Err(_) => {
                        pane.error = Some(
                            "Couldn’t remove this sound. Check the profile and try again.".into(),
                        )
                    }
                }
            },
        )
        .detach();
    })
    .confirm(
        format!("Remove “{title}”?"),
        "The original audio file will be kept.",
        "Remove",
    )
}

pub(super) fn forget_sound(p: &mut SettingsPreferences, path: &str) {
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

impl SettingsPane {
    fn play_sound(&mut self, path: &str, cx: &mut Context<Self>) {
        let Some(profile) = cx.try_global::<Profile>() else {
            self.error = Some(store::UNAVAILABLE.into());
            return;
        };
        let playback = profile.service.preview_sound(path);
        self.error = None;
        self.notification_state.preview = Some(cx.spawn(async move |weak, cx| {
            if let Ok(false) = playback.await {
                let _ = weak.update(cx, |pane, cx| {
                    if pane.current_tab() == SettingsTab::Notifications {
                        pane.error = Some(
                            "Couldn’t play this sound. Check the audio file and output device."
                                .into(),
                        );
                        cx.notify();
                    }
                });
            }
        }));
    }

    fn select_sound(&mut self, alert: Alert, path: String, cx: &mut Context<Self>) {
        if self.saving
            || !self.preferences.notifications_enabled
            || !self.preferences.notification_sounds_enabled
        {
            return;
        }
        let previous = alert.select(&mut self.preferences, path);
        self.sound_changed(Some(previous), cx);
    }

    fn import_sound(
        &mut self,
        store: SoundStore,
        source: PathBuf,
        target: Option<Alert>,
        cx: &mut Context<Self>,
    ) {
        self.saving = true;
        desktop_ui::run(
            cx,
            async move {
                let path = store.import(source).await?;
                Ok((store, path))
            },
            move |pane, result, cx| {
                pane.saving = false;
                match result {
                    Ok((store, path)) if store.active() => {
                        let previous = add_copy(&mut pane.preferences, path.clone(), target);
                        pane.sound_changed(previous, cx);
                        pane.play_sound(&path, cx);
                    }
                    Ok(_) => (),
                    Err(error) => pane.error = Some(store::import_failure(&error).into()),
                }
            },
        )
        .detach();
    }

    fn sound_changed(&mut self, previous: Option<String>, cx: &mut Context<Self>) {
        self.notification_state.preview = None;
        self.error = None;
        self.changed(cx);
        #[cfg(target_os = "macos")]
        if let Some(previous) = previous
            && previous != self.preferences.chat_finished_sound_path
            && previous != self.preferences.action_required_sound_path
            && let Some(profile) = cx.try_global::<Profile>()
        {
            let cleared = profile.service.forget_prepared_sound(Some(&previous));
            cx.spawn(async move |weak, cx| {
                if !cleared.await.unwrap_or(false) {
                    let _ = weak.update(cx, |pane, cx| {
                        if pane.current_tab() == SettingsTab::Notifications {
                            pane.error =
                                Some("Couldn’t clear a prepared notification sound.".into());
                            cx.notify();
                        }
                    });
                }
            })
            .detach();
        }
        #[cfg(not(target_os = "macos"))]
        let _ = previous;
    }
}

pub(super) fn add_copy(
    p: &mut SettingsPreferences,
    path: String,
    target: Option<Alert>,
) -> Option<String> {
    if !p.custom_sounds.contains(&path) {
        p.custom_sounds.push(path.clone());
    }
    target.map(|alert| alert.select(p, path))
}
