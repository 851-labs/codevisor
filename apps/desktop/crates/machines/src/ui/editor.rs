use super::*;
use crate::fields::{Field, Kind, Section};
use gpui::{ClipboardItem, Entity};
use gpui_component::input::{Input, InputContentType, InputState};

const IMAGE_GUIDE: &str = r#"RUN installer=$(mktemp) && \
    curl -fsSL https://www.codevisor.dev/install.sh -o "$installer" && \
    sh "$installer" --sandbox-image && \
    rm -f "$installer""#;

impl View<'_, '_> {
    pub(super) fn edit_sheet(&self, editor: &Editor) -> Div {
        let mut footer = self.actions().justify_between();
        let mut left = row().gap(px(6.)).flex_wrap().child(self.button(
            "cancel-edit",
            "Cancel",
            MachinesPane::back,
        ));
        match &editor.target {
            Target::Provider { id: Some(id), .. } => {
                let id = id.clone();
                left = left.child(
                    self.button("delete-provider", "Delete…", move |pane, cx| {
                        pane.request(Operation::DeleteProvider(id.clone()), cx);
                    })
                    .danger(),
                );
            }
            Target::Provider { id: None, .. } => {
                left = left.child(self.button("vendor-back", "Back", |pane, cx| {
                    pane.show(Page::Vendors, cx)
                }));
            }
            Target::Machine { machine, .. } if self.pane.removal(machine).is_some() => {
                let id = machine.clone();
                left = left.child(
                    self.button("disconnect-editor", "Disconnect…", move |pane, cx| {
                        pane.disconnect(&id, cx);
                    })
                    .danger(),
                );
            }
            _ => {}
        }
        let valid = editor.filled();
        footer = footer.child(left).child(
            self.button("submit-editor", editor.submit, MachinesPane::submit)
                .primary()
                .disabled(self.pane.write.is_some() || !valid),
        );
        self.sheet(&editor.title, self.fields(editor), footer)
    }

    pub(super) fn profile_page(&self, editor: &Editor) -> Div {
        let mut body = self.fields(editor);
        if let Target::Profile { id: Some(id), .. } = &editor.target {
            let id = id.clone();
            let mut actions = self.actions();
            if editor.dirty() && (editor.invalid.is_some() || self.pane.error.is_some()) {
                actions = actions.child(self.button(
                    "discard-profile",
                    "Discard Changes",
                    MachinesPane::home,
                ));
            }
            body = body.child(
                actions.child(
                    self.button("delete-profile", "Delete…", move |pane, cx| {
                        pane.request(Operation::DeleteProfile(id.clone()), cx);
                    })
                    .tooltip("Delete this profile"),
                ),
            );
        }
        body
    }

    fn fields(&self, editor: &Editor) -> Div {
        let visible = |section: Section| {
            editor
                .fields
                .iter()
                .filter(move |f| f.section == section && f.visible(&editor.draft))
        };
        let mut body = self.stack();
        if let Target::Profile {
            account, vendor, ..
        } = &editor.target
            && let Some(provider) = self.pane.data.catalog.account(account)
        {
            let title = self
                .pane
                .data
                .catalog
                .title(provider, &self.pane.data.machines);
            body = body.child(
                row()
                    .gap(px(6.))
                    .child(icon(super::sandboxes::vendor_icon(vendor), 16.))
                    .child(self.heading(title)),
            );
        }
        if let Target::Machine { machine, .. } = &editor.target {
            let symbol = super::machines::machine_icon(Some(&editor.text("icon")));
            let local = self
                .pane
                .data
                .machine(machine)
                .is_some_and(|m| m.is_current);
            body = body.child(
                row()
                    .gap(px(10.))
                    .child(
                        row()
                            .size(px(52.))
                            .justify_center()
                            .rounded(px(12.))
                            .bg(self.cx.theme().primary)
                            .child(
                                icon(symbol, 26.).text_color(self.cx.theme().primary_foreground),
                            ),
                    )
                    .child(self.pair(
                        editor.text("name"),
                        if local {
                            "This machine"
                        } else {
                            "Codevisor Cloud"
                        },
                    )),
            );
        }
        let mut main: Vec<_> = visible(Section::Main)
            .map(|field| self.field(editor, field))
            .collect();
        if let Some(rate) = editor.gpu_cost() {
            main.push(self.line("GPU cost while running", format!("${rate:.2}/hr")));
        }
        if !main.is_empty() {
            body = body.child(self.card(main));
        }
        let lifecycle: Vec<_> = visible(Section::Lifecycle).collect();
        if !lifecycle.is_empty() {
            let rows = lifecycle
                .iter()
                .map(|field| self.field(editor, field))
                .collect();
            let notes = lifecycle
                .iter()
                .filter_map(|f| f.description.clone())
                .map(|text| self.note(text));
            body = body.child(self.group().child(self.card(rows)).children(notes));
        }
        let advanced: Vec<_> = visible(Section::Advanced).collect();
        if !advanced.is_empty() {
            body = body.child(self.advanced(editor, advanced));
        }
        if let Some(note) = &editor.note {
            body = body.child(self.note(note.clone()));
        }
        if let Some(invalid) = &editor.invalid
            && !editor
                .fields
                .iter()
                .any(|f| f.key == invalid.key && f.visible(&editor.draft))
        {
            body = body.child(self.warning(invalid.message.clone()));
        }
        body
    }

    fn advanced(&self, editor: &Editor, fields: Vec<&Field>) -> Div {
        let symbol = if editor.advanced {
            IconName::ChevronDown
        } else {
            IconName::ChevronRight
        };
        let toggle = row()
            .gap(px(6.))
            .child(
                self.button("toggle-advanced", "Advanced", MachinesPane::toggle_advanced)
                    .icon(symbol)
                    .ghost(),
            )
            .when(!editor.advanced, |line| {
                line.child(
                    self.note(editor.custom_fields().join(", "))
                        .truncate()
                        .min_w_0()
                        .flex_1(),
                )
            });
        let mut group = self.group().child(toggle);
        if editor.advanced {
            let mut rows: Vec<_> = fields
                .iter()
                .map(|field| self.field(editor, field))
                .collect();
            if fields.iter().any(|field| field.supports_image_install) {
                rows.push(
                    row().child(
                        self.button(
                            "image-guide",
                            "How to start sandboxes faster",
                            MachinesPane::image_guide,
                        )
                        .link(),
                    ),
                );
            }
            group = group.child(self.card(rows));
        }
        group
    }

    fn field(&self, editor: &Editor, field: &Field) -> Div {
        let label = div().min_w_0().flex_1().child(field.label.clone());
        let mut line = row().gap(px(8.)).justify_between().child(label);
        let disabled = self.pane.write.is_some() && !editor.editing_profile();
        if field.kind == Kind::Boolean {
            let key = field.key.clone();
            let checked = matches!(editor.draft.get(&key), Some(Value::Flag(true)));
            let id: SharedString = format!("flag-{key}").into();
            line = line.child(
                Switch::new(id)
                    .checked(checked)
                    .small()
                    .accessibility_label(field.label.clone())
                    .disabled(disabled)
                    .on_change(self.cx.listener(move |pane, value, _, cx| {
                        pane.edit_value(&key, Value::Flag(*value), true, cx);
                    })),
            );
        } else if field.choices.is_some() {
            line = line.child(self.picker(editor, field, disabled));
        } else if let Some((state, _)) = editor.inputs.get(&field.key) {
            line = line.child(self.input(editor, field, state, disabled));
        } else {
            line = line.child(self.note("Update required"));
        }
        let mut result = column().gap(px(4.)).child(line);
        if field.kind == Kind::Machine && field.choices.as_ref().is_some_and(Vec::is_empty) {
            result = result.child(self.note("None of your connected Macs can run this provider."));
        }
        if field.section != Section::Lifecycle
            && let Some(note) = field.description.as_ref().or(field.help.as_ref())
            && Some(note) != editor.note.as_ref()
        {
            result = result.child(self.note(note.clone()));
        }
        if let Some(invalid) = &editor.invalid
            && field.key == invalid.key
        {
            result = result.child(
                self.warning(invalid.message.clone())
                    .id(SharedString::from(format!("invalid-{}", field.key)))
                    .role(gpui::Role::Alert),
            );
        }
        result
    }

    fn input(
        &self,
        editor: &Editor,
        field: &Field,
        state: &Entity<InputState>,
        disabled: bool,
    ) -> Div {
        let mut label = field.label.clone();
        if field.secret() && editor.saved_secret(&field.key) {
            label.push_str(", saved. Leave blank to keep it");
        } else if field.required {
            label.push_str(", required");
        }
        if let Some(error) = editor.invalid.as_ref().filter(|e| e.key == field.key) {
            label.push_str(&format!(". {}", error.message));
        }
        let input = Input::new(state)
            .small()
            .aria_label(label)
            .accessibility_id(format!("machine-input-{}", field.key))
            .disabled(disabled)
            .when(field.secret(), |input| {
                input.content_type(InputContentType::Password)
            })
            .when(field.kind == Kind::Url, |input| {
                input.content_type(InputContentType::Url)
            });
        div().min_w_0().w(relative(0.59)).child(input)
    }

    fn picker(&self, editor: &Editor, field: &Field, disabled: bool) -> AnyElement {
        let selected = editor.text(&field.key);
        let mut choices = field.choices.clone().unwrap_or_default();
        let empty = if field.kind == Kind::Machine {
            "Choose a Mac"
        } else {
            "Choose…"
        };
        let label = choices
            .iter()
            .find(|c| c.value == selected)
            .map(|c| c.title())
            .unwrap_or_else(|| empty.into());
        if !field.required
            && field.default.is_none()
            && field.steps.is_none()
            && !choices.is_empty()
            && choices.iter().all(|c| !c.value.is_empty())
        {
            choices.insert(0, crate::fields::Choice::new("", "None"));
        }
        let options: Vec<_> = choices
            .iter()
            .map(|choice| (choice.title(), field.selection(choice)))
            .collect();
        let key = field.key.clone();
        let id: SharedString = format!("choice-{key}").into();
        let entity = self.cx.weak_entity();
        Button::new(id)
            .small()
            .compact()
            .max_w(px(235.))
            .label(label.clone())
            .dropdown_caret(true)
            .accessibility_label(format!("{}, {label}", field.label))
            .when_some(editor.pickers.get(&field.key), |button, focus| {
                button.track_focus(focus)
            })
            .tooltip(label)
            .disabled(disabled || choices.is_empty())
            .dropdown_menu_with_anchor(Anchor::TopRight, move |mut menu, _, _| {
                for (title, selection) in &options {
                    let entity = entity.clone();
                    let key = key.clone();
                    let value = selection.clone();
                    menu = menu.item(
                        PopupMenuItem::new(title.clone())
                            .checked(value.text() == selected)
                            .on_click(move |_, _, cx| {
                                let _ = entity.update(cx, |pane, cx| {
                                    pane.edit_value(&key, value.clone(), true, cx)
                                });
                            }),
                    );
                }
                menu.scrollable(true).max_w(px(350.)).max_h(px(330.))
            })
            .into_any_element()
    }

    pub(super) fn image_guide(&self) -> Div {
        let body = self
            .group()
            .child(self.note("Add this to your Dockerfile and rebuild."))
            .child(self.card(vec![div().text_size(px(11.)).child(IMAGE_GUIDE)]));
        let footer = self
            .actions()
            .child(self.button("copy-dockerfile", "Copy", |pane, cx| {
                cx.write_to_clipboard(ClipboardItem::new_string(IMAGE_GUIDE.into()));
                pane.message = Some("Copied".into());
                cx.notify();
            }))
            .child(
                self.button("dismiss-guide", "Done", MachinesPane::back)
                    .primary(),
            );
        self.sheet("Preinstall Codevisor", body, footer)
    }
}
