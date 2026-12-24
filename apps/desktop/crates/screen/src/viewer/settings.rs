use crate::{
    ScreenPane,
    native::audio::{Control, Settings},
    session::{Command, Snapshot},
};
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Selectable, Sizable,
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenuItem},
    slider::{Slider, SliderState},
    switch::Switch,
};
use gpui_kit_assets::IconName as Icon;

#[derive(Default)]
pub(crate) struct Draft {
    sound: Option<SoundDraft>,
    dynamic: bool,
    screenshots: bool,
    original_display: Option<String>,
    display: Option<String>,
    scale: Option<u8>,
}

struct SoundDraft {
    control: Control,
    original: Settings,
    enabled: bool,
    volume: Entity<SliderState>,
}

impl SoundDraft {
    fn new(control: &Control, cx: &mut Context<ScreenPane>) -> Self {
        let original = control.settings();
        let volume = cx.new(|_| {
            SliderState::new()
                .min(0.)
                .max(100.)
                .step(1.)
                .default_value(f32::from(original.volume))
        });
        Self {
            control: control.clone(),
            original,
            enabled: original.enabled,
            volume,
        }
    }

    fn apply(&self, cx: &App) {
        let volume = self.volume.read(cx).value().end().round() as u8;
        self.control.apply(self.original, self.enabled, volume);
    }

    fn section(&self, cx: &mut Context<ScreenPane>) -> Div {
        let current = self.control.settings();
        let available = self.control.available() && current == self.original;
        let toggle = Switch::new("viewer-sound")
            .small()
            .checked(available && self.enabled)
            .disabled(!available)
            .on_click(cx.listener(|pane, value: &bool, _, cx| {
                if let Some(sound) = pane
                    .settings
                    .as_mut()
                    .and_then(|draft| draft.sound.as_mut())
                {
                    sound.enabled = *value;
                }
                cx.notify();
            }));
        let volume = row()
            .gap_2()
            .w(px(205.))
            .child(icon(Icon::Volume, 14.))
            .child(
                div().flex_1().child(
                    Slider::new(&self.volume)
                        .accessibility_label("Volume")
                        .disabled(!available || !self.enabled),
                ),
            )
            .child(icon(Icon::Volume2, 16.));
        group(cx)
            .child(field("Play this machine’s sound").child(toggle))
            .child(field("Volume").child(volume))
            .when_some(current.error, |g, error| g.child(note(error, cx)))
    }
}

impl Draft {
    fn selection<'a>(&'a self, view: &Snapshot) -> Option<&'a str> {
        self.display
            .as_deref()
            .filter(|id| view.picked() != Some(*id) && view.displays.iter().any(|d| d.id == *id))
    }

    fn scalable(&self, view: &Snapshot) -> bool {
        !self.dynamic
            && self.original_display == view.selected
            && self
                .display
                .as_ref()
                .is_none_or(|id| Some(id) == self.original_display.as_ref())
            && view.provider == "VNC"
            && view.display().is_some_and(|d| d.scales.contains(&2))
    }

    fn scale_change(&self, view: &Snapshot) -> Option<u8> {
        self.scale.filter(|&s| {
            self.scalable(view) && view.display().is_some_and(|d| d.scales.contains(&s))
        })
    }
}

impl ScreenPane {
    pub(super) fn edit_settings(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.suspend_input();
        w.focus(&self.focus, cx);
        self.settings = Some(Draft {
            sound: self
                .view
                .sound
                .as_ref()
                .map(|control| SoundDraft::new(control, cx)),
            original_display: self.view.selected.clone(),
            dynamic: self.resolution.enabled,
            screenshots: self.local_screenshots,
            ..Draft::default()
        });
        cx.notify();
    }

    pub(crate) fn apply_viewer_settings(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = self.settings.take() else {
            return;
        };
        if let Some(sound) = &draft.sound {
            sound.apply(cx);
        }
        if self.local_screenshots != draft.screenshots {
            self.local_screenshots = draft.screenshots;
            self.remember(crate::preferences::Change::ForwardScreenshots(
                !draft.screenshots,
            ));
        }
        let scale = draft.scale_change(&self.view);
        if self.view.resizable || !draft.dynamic {
            self.set_dynamic(draft.dynamic, scale, cx);
        }
        if let Some(id) = draft.selection(&self.view) {
            self.choose(Some(id.into()), cx);
        } else if let Some(scale) = scale {
            self.send(Command::Scale(scale));
        }
        w.focus(&self.focus, cx);
        cx.notify();
    }

    pub(crate) fn settings_sheet(&self, draft: &Draft, cx: &mut Context<Self>) -> Div {
        let (reached, address) = if self.client.is_relayed() {
            ("Codevisor Remote", None)
        } else if self.client.is_remote() {
            ("Codevisor server", host_address(self.client.base_url()))
        } else {
            ("Codevisor on this computer", None)
        };
        let connection = group(cx)
            .child(value("Reached through", reached, cx))
            .when_some(address, |g, a| g.child(value("Address", a, cx)));
        let keyboard = if cfg!(target_os = "macos") {
            "Take screenshots on this Mac"
        } else {
            "Take screenshots on this computer"
        };
        let shortcuts = group(cx).child(
            field(keyboard).child(
                Switch::new("local-screenshots")
                    .small()
                    .checked(draft.screenshots)
                    .on_click(cx.listener(|p, v: &bool, _, cx| {
                        if let Some(draft) = &mut p.settings {
                            draft.screenshots = *v;
                        }
                        cx.notify();
                    })),
            ),
        );
        let sizing =
            "Dynamic Resolution resizes this machine’s screen to fit your window as you resize it.";
        let explanation = if self.view.provider == "v2" {
            format!("{sizing} While you’re connected, its own display mirrors the new size.")
        } else {
            sizing.to_owned()
        };
        let screenshots = if !draft.screenshots {
            "Your operating system may still handle some screenshot shortcuts locally."
        } else if cfg!(target_os = "macos") {
            "⇧⌘3, ⇧⌘4, ⇧⌘5, and ⇧⌘6 aren’t sent to the remote machine."
        } else {
            "Screenshot shortcuts aren’t sent to the remote machine."
        };
        let content = column()
            .min_h_0()
            .gap_2()
            .p_5()
            .id("viewer-machine-settings")
            .overflow_y_scroll()
            .child(header("Machine"))
            .child(group(cx).child(value("Name", self.view.name.clone(), cx)))
            .child(header("Connection"))
            .child(connection)
            .child(header("Display"))
            .child(self.display_settings(draft, cx))
            .child(note(explanation, cx))
            .when_some(draft.sound.as_ref(), |content, sound| {
                content.child(header("Sound")).child(sound.section(cx))
            })
            .child(header("Keyboard"))
            .child(shortcuts)
            .child(note(screenshots, cx));
        let footer = row()
            .px_5()
            .pb_5()
            .pt_1()
            .gap_2()
            .when_some(self.view.connected_at, |footer, start| {
                footer.child(
                    note(connected(start.elapsed().as_secs()), cx)
                        .min_w_0()
                        .truncate(),
                )
            })
            .child(div().flex_1())
            .child(
                Button::new("cancel-settings")
                    .label("Cancel")
                    .on_click(cx.listener(|p, _, w, cx| {
                        p.settings = None;
                        w.focus(&p.focus, cx);
                        cx.notify();
                    })),
            )
            .child(
                Button::new("save-settings")
                    .primary()
                    .label("Done")
                    .on_click(cx.listener(|p, _, w, cx| p.apply_viewer_settings(w, cx))),
            );
        let sheet = column()
            .w(px(480.))
            .max_w_full()
            .max_h_full()
            .min_h_0()
            .rounded_xl()
            .bg(cx.theme().popover)
            .shadow_lg()
            .occlude()
            .child(content)
            .child(footer);
        column()
            .absolute()
            .inset_0()
            .p_4()
            .items_center()
            .justify_center()
            .occlude()
            .bg(rgba(0x00000038))
            .child(sheet)
    }

    fn display_settings(&self, draft: &Draft, cx: &mut Context<Self>) -> Div {
        let toggle = Switch::new("dynamic-resolution")
            .small()
            .checked(draft.dynamic)
            .disabled(!self.view.resizable && !draft.dynamic)
            .on_click(cx.listener(|p, v: &bool, _, cx| {
                if let Some(draft) = &mut p.settings {
                    draft.dynamic = *v;
                }
                cx.notify();
            }));
        let mut settings = group(cx).child(field("Dynamic Resolution").child(toggle));
        if !self.view.resizable {
            let reason = self
                .view
                .resize_issue
                .as_deref()
                .unwrap_or("This machine can’t change its resolution over this connection.");
            settings = settings.child(note(reason.to_owned(), cx));
        }
        if self.view.displays.len() > 1 {
            settings = settings.child(field("Display").child(self.display_picker(draft, cx)));
        }
        if draft.scalable(&self.view)
            && let Some(display) = self.view.display()
        {
            let mut scales = row().gap_1();
            for &s in &display.scales {
                if !matches!(s, 1 | 2) {
                    continue;
                }
                scales = scales.child(
                    Button::new(("viewer-scale", usize::from(s)))
                        .small()
                        .label(format!("{s}×"))
                        .selected(draft.scale.or(self.view.scale) == Some(s))
                        .on_click(cx.listener(move |p, _, _, cx| {
                            if let Some(draft) = &mut p.settings {
                                draft.scale = Some(s);
                            }
                            cx.notify();
                        })),
                );
            }
            settings = settings.child(field("Desktop Scale").child(scales));
        }
        settings
    }

    fn display_picker(&self, draft: &Draft, cx: &mut Context<Self>) -> impl IntoElement {
        let displays = self.view.displays.clone();
        let selected = draft.selection(&self.view).or(self.view.picked());
        let index = displays
            .iter()
            .position(|d| Some(d.id.as_str()) == selected)
            .unwrap_or_default();
        let weak = cx.weak_entity();
        Button::new("settings-display")
            .small()
            .ghost()
            .dropdown_caret(true)
            .max_w(px(250.))
            .truncate()
            .label(displays[index].name.clone())
            .dropdown_menu(move |mut menu, _, _| {
                for (i, d) in displays.iter().enumerate() {
                    let weak = weak.clone();
                    let id = d.id.clone();
                    menu = menu.item(
                        PopupMenuItem::new(d.name.clone())
                            .checked(i == index)
                            .on_click(move |_, _, cx| {
                                let _ = weak.update(cx, |p, cx| {
                                    if let Some(draft) = &mut p.settings {
                                        draft.display = Some(id.clone());
                                    }
                                    cx.notify();
                                });
                            }),
                    );
                }
                menu.scrollable(true).max_h(px(320.))
            })
    }
}

fn connected(seconds: u64) -> String {
    let when = match seconds {
        0..60 => "just now".to_owned(),
        60..3600 => format!("{} min ago", seconds / 60),
        3600..86400 => format!("{} hr ago", seconds / 3600),
        _ => format!("{} d ago", seconds / 86400),
    };
    format!("Last connected {when}")
}

fn host_address(origin: &str) -> Option<String> {
    let url = url::Url::parse(origin).ok()?;
    let host = url.host()?.to_string();
    Some(
        url.port()
            .map_or_else(|| host.clone(), |port| format!("{host}:{port}")),
    )
}

fn field(name: &'static str) -> Div {
    row().justify_between().gap_2().child(name)
}

fn value(name: &'static str, value: impl Into<SharedString>, cx: &App) -> Div {
    field(name).child(muted(value, cx).min_w_0().truncate())
}

fn header(name: &'static str) -> Div {
    div().font_weight(FontWeight::SEMIBOLD).child(name)
}

fn note(message: impl Into<SharedString>, cx: &App) -> Div {
    muted(message, cx).text_size(px(12.))
}

fn group(cx: &App) -> Div {
    column().gap_2().p_3().rounded_lg().bg(cx.theme().muted)
}

#[cfg(test)]
mod tests {
    use super::{Draft, Snapshot, host_address};

    #[test]
    fn address_is_limited_to_the_host_and_port() {
        assert_eq!(
            host_address("https://example.invalid:7000/a?b").as_deref(),
            Some("example.invalid:7000")
        );
        assert_eq!(
            host_address("http://[::1]:4040/").as_deref(),
            Some("[::1]:4040")
        );
        assert_eq!(host_address("invalid"), None);
    }

    #[test]
    fn an_open_draft_cannot_select_a_removed_display_or_scale_the_wrong_one() {
        let mut view = Snapshot {
            provider: "VNC",
            selected: Some("one".into()),
            ..Default::default()
        };
        let one = serde_json::from_str(
            r#"{"id":"one","name":"A","width":1000,"height":800,"scales":[1,2]}"#,
        )
        .unwrap();
        let two = serde_json::from_str(
            r#"{"id":"two","name":"B","width":800,"height":800,"scales":[1,2]}"#,
        )
        .unwrap();
        view.displays = vec![one, two].into();
        let mut draft = Draft {
            original_display: view.selected.clone(),
            scale: Some(2),
            ..Default::default()
        };
        assert_eq!(draft.scale_change(&view), Some(2));
        draft.dynamic = true;
        assert_eq!(draft.scale_change(&view), None);
        draft.dynamic = false;
        draft.display = Some("two".into());
        assert_eq!(draft.selection(&view), Some("two"));
        assert_eq!(draft.scale_change(&view), None);
        view.selected = Some("two".into());
        assert_eq!(draft.scale_change(&view), None);
        view.selected = Some("one".into());
        view.displays = view.displays[..1].into();
        assert_eq!(draft.scale_change(&view), None);
        assert_eq!(draft.selection(&view), None);
    }
}
