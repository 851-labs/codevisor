use super::*;
use gpui::{RenderOnce, WeakEntity};
use gpui_component::{button::Button, input::Input, tooltip::Tooltip};

pub(super) struct Folder {
    pub machine: Machine,
    pub settings: Option<CloneSettings>,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct CloneSettings {
    base_folder: String,
    default_base_folder: String,
}

impl Folder {
    pub fn row(self: &Arc<Self>, ui: &Ui) -> Div {
        let row = row().gap(px(10.)).child(self.machine.icon(ui)).child(
            div()
                .flex_1()
                .min_w_0()
                .truncate()
                .child(self.machine.name().to_owned()),
        );
        if self.settings.is_none() {
            return row
                .child(ui.note("Clone location unavailable"))
                .child(ui.button(
                    format!("retry-{}", self.machine.id()),
                    "Retry",
                    Action::new(SettingsPane::refresh),
                ));
        }
        row.child(Editor {
            folder: Arc::downgrade(self),
            pane: ui.cx.weak_entity(),
            busy: ui.busy(),
        })
    }

    fn save(
        self: &Arc<Self>,
        draft: &str,
        editor: WeakEntity<Draft>,
        pane: &mut SettingsPane,
        cx: &mut Context<SettingsPane>,
    ) {
        if pane.history.current != Page::Tab(SettingsTab::Projects)
            || pane.loading.is_some()
            || pane.form.is_some()
            || pane.confirmation.is_some()
        {
            return;
        }
        let Some(settings) = &self.settings else {
            return;
        };
        if draft.trim() == settings.base_folder {
            return;
        }
        let folder = self.clone();
        let change = settings.change(draft);
        let name = self.machine.name().to_owned();
        pane.run(
            cx,
            async move { Ok(folder.update(change).await) },
            move |pane, result, cx| match result {
                Ok(Some(saved)) => {
                    let _ = editor.update(cx, |draft, _| draft.saved = Some(saved.base_folder));
                    pane.saved(cx);
                }
                Err(error) => {
                    if pane.screen.is_none() {
                        pane.reload(cx);
                    }
                    let action = format!("save the clone folder on {name}");
                    pane.error = Some(action::failure(&error, &action));
                }
                Ok(None) => {
                    pane.reload(cx);
                    pane.error = Some(format!(
                        "Couldn’t verify the clone folder on {name}. Review the current folder and try again."
                    ));
                }
            },
        );
    }

    async fn update(&self, change: Call) -> Result<Option<CloneSettings>> {
        self.machine.verify().await?;
        let current: CloneSettings = self.machine.read(CLONE_SETTINGS).await?;
        if Some(&current) != self.settings.as_ref() {
            return Ok(None);
        }
        self.machine.send(change).await.map(Some)
    }
}

impl CloneSettings {
    fn change(&self, draft: &str) -> Call {
        let path = draft.trim();
        let folder = (!path.is_empty() && path != self.default_base_folder).then_some(path);
        Call::Put(CLONE_SETTINGS.into(), json!({ "baseFolder": folder }))
    }
}

#[derive(IntoElement)]
struct Editor {
    folder: Weak<Folder>,
    pane: WeakEntity<SettingsPane>,
    busy: bool,
}

struct Draft {
    folder: Arc<Folder>,
    input: Entity<InputState>,
    saved: Option<String>,
}

impl Draft {
    fn new(
        folder: &Arc<Folder>,
        settings: &CloneSettings,
        pane: WeakEntity<SettingsPane>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let input = cx.new(|cx| {
            InputState::new(window, cx)
                .default_value(settings.base_folder.clone())
                .placeholder(settings.default_base_folder.clone())
        });
        cx.subscribe(
            &input,
            move |draft, _, event: &InputEvent, cx| match event {
                InputEvent::Change => cx.notify(),
                InputEvent::PressEnter { .. } => {
                    let value = draft.input.read(cx).value();
                    let editor = cx.weak_entity();
                    let _ = pane.update(cx, |pane, cx| draft.folder.save(&value, editor, pane, cx));
                }
                _ => {}
            },
        )
        .detach();
        Self {
            folder: folder.clone(),
            input,
            saved: None,
        }
    }

    fn bind(
        &mut self,
        folder: &Arc<Folder>,
        settings: &CloneSettings,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<InputState> {
        let same = self.folder.machine.same_route(&folder.machine)
            && self.folder.settings == folder.settings;
        let saved = self.saved.take();
        let value = if same {
            saved
        } else {
            Some(settings.base_folder.clone())
        };
        if let Some(value) = value {
            self.input.update(cx, |input, cx| {
                input.set_placeholder(settings.default_base_folder.clone(), window, cx);
                input.set_value(value, window, cx);
            });
        }
        self.folder = folder.clone();
        self.input.clone()
    }
}

impl RenderOnce for Editor {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let Some(folder) = self.folder.upgrade() else {
            return div();
        };
        let Some(settings) = &folder.settings else {
            return div();
        };
        let id = format!("project-folder-{}", folder.machine.id());
        let editor = window.use_keyed_state(id, cx, |window, cx| {
            Draft::new(&folder, settings, self.pane.clone(), window, cx)
        });
        let input = editor.update(cx, |draft, cx| draft.bind(&folder, settings, window, cx));
        let draft = input.read(cx).value();
        let dirty = draft.trim() != settings.base_folder;
        let label = format!("Clone folder on {}", folder.machine.name());
        let hint = if draft.is_empty() {
            settings.default_base_folder.clone().into()
        } else {
            draft.clone()
        };
        row()
            .gap(px(6.))
            .min_w_0()
            .w(gpui::relative(0.65))
            .max_w(px(302.))
            .child(
                div()
                    .id(format!("clone-folder-{}", folder.machine.id()))
                    .flex_1()
                    .min_w_0()
                    .rounded(px(6.))
                    .tooltip(move |window, cx| Tooltip::new(hint.clone()).build(window, cx))
                    .child(folder_input(
                        Input::new(&input)
                            .small()
                            .bordered(true)
                            .focus_bordered(true)
                            .aria_label(label)
                            .disabled(self.busy),
                        cx.theme(),
                    )),
            )
            .when(
                dirty || settings.base_folder != settings.default_base_folder,
                |row| {
                    let (title, path, hint) = if dirty {
                        ("Save", draft.to_string(), "Save clone folder".to_owned())
                    } else {
                        (
                            "Reset",
                            String::new(),
                            format!("Use {}", settings.default_base_folder),
                        )
                    };
                    row.child(
                        Button::new(format!("save-folder-{}", folder.machine.id()))
                            .small()
                            .compact()
                            .disabled(self.busy)
                            .label(title)
                            .tooltip(hint)
                            .on_click(move |_, _, cx| {
                                if let Some(folder) = self.folder.upgrade() {
                                    let _ = self.pane.update(cx, |pane, cx| {
                                        folder.save(&path, editor.downgrade(), pane, cx)
                                    });
                                }
                            }),
                    )
                },
            )
    }
}

fn folder_input<T: Styled>(field: T, theme: &gpui_component::Theme) -> T {
    field
        .h(px(26.))
        .px(px(6.))
        .text_size(px(13.))
        .rounded(px(6.))
        .bg(if theme.is_dark() {
            gpui::black().opacity(0.38)
        } else {
            gpui::white()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_line_folder_input_keeps_the_native_field_height_and_padding() {
        use crate::grouped::tests::fixed;
        let theme = gpui_component::Theme::default();
        let mut field = folder_input(div(), &theme);
        let style = field.style();
        assert_eq!(fixed(style.size.height), px(26.));
        assert_eq!(fixed(style.padding.left), px(6.));
        assert_eq!(fixed(style.padding.right), px(6.));
        assert_eq!(fixed(style.text.font_size), px(13.));
        assert_eq!(fixed(style.corner_radii.top_left), px(6.));
    }

    #[test]
    fn clone_folder_paths_belong_to_the_destination_and_reset_uses_null() {
        let settings = CloneSettings {
            base_folder: "/src".into(),
            default_base_folder: "/home/example/repos".into(),
        };
        for (draft, expected) in [
            ("  ", Value::Null),
            (" /home/example/repos ", Value::Null),
            ("  ~/src  ", json!("~/src")),
            (r"D:\Source Files", json!(r"D:\Source Files")),
        ] {
            let Call::Put(path, body) = settings.change(draft) else {
                panic!()
            };
            assert_eq!(path, "/v1/projects/clone-settings");
            assert_eq!(body, json!({"baseFolder":expected}));
        }
    }
}
