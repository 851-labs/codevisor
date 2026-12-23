use super::{Destination, Editor, Operation};
use crate::{
    models::{Catalog, Field, Pick},
    sheet,
};
use desktop_ui::{muted, row};
use gpui::{Anchor, Context, Div, WeakEntity, prelude::*, px};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    input::Input,
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
    spinner::Spinner,
};

impl Editor {
    pub(super) fn identity(&self, cx: &Context<Self>) -> Div {
        let input = Input::new(&self.name)
            .aria_label("Bot name")
            .small()
            .appearance(false)
            .disabled(matches!(self.operation, Some(Operation::Saving)));
        sheet::card(cx)
            .child(sheet::field("Name").child(input.w(px(260.))))
            .child(sheet::divider(cx))
            .child(sheet::field("Machine").child(self.machine_picker(cx)))
    }

    fn machine_picker(&self, cx: &Context<Self>) -> Div {
        if self.setup.is_some() {
            return row().child(Spinner::new().small());
        }
        if self.destinations.is_empty() {
            return muted(self.machine_name().to_owned(), cx).truncate();
        }
        let local_name = self
            .machine
            .as_ref()
            .map(|m| m.name.clone())
            .unwrap_or_default();
        let machines = self.destinations.clone();
        let selected = self.destination.as_ref().map(|m| m.id.clone());
        let editor = cx.weak_entity();
        row().child(
            dropdown("machine", self.machine_name(), self.operation.is_some())
                .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, _| {
                    let local = destination_item(local_name.clone(), None, &editor)
                        .checked(selected.is_none());
                    let mut menu = menu.item(local);
                    for machine in &machines {
                        menu = menu.item(
                            destination_item(machine.name.clone(), Some(machine.clone()), &editor)
                                .checked(selected.as_ref() == Some(&machine.id))
                                .disabled(!machine.online),
                        );
                    }
                    menu
                }),
        )
    }

    pub(super) fn model_section(&self, cx: &Context<Self>) -> Div {
        let group = sheet::section("Model");
        let Some(active) = self.catalog.as_ref().and_then(Catalog::selected) else {
            let content = if self.models.is_some() {
                row()
                    .min_h(px(38.))
                    .justify_between()
                    .child(muted("Loading Models…", cx))
                    .child(Spinner::new().small())
            } else {
                row()
                    .min_h(px(38.))
                    .justify_between()
                    .child(muted("No signed-in harnesses on this machine.", cx))
                    .child(
                        Button::new("reload-models")
                            .ghost()
                            .small()
                            .label("Retry")
                            .on_click(cx.listener(|editor, _, _, cx| editor.load(cx))),
                    )
            };
            return group.child(sheet::card(cx).child(content));
        };
        let mut fields = sheet::card(cx);
        if let Some(model) = active.model() {
            fields = fields.child(self.model_field("Model", model, true, cx));
        }
        for field in active.parameters() {
            fields = fields.child(sheet::divider(cx)).child(self.model_field(
                &field.name,
                field,
                false,
                cx,
            ));
        }
        group.child(fields)
    }

    fn model_field(&self, label: &str, field: &Field, model: bool, cx: &Context<Self>) -> Div {
        let editor = cx.weak_entity();
        let field_id = field.id.clone();
        let popup = dropdown(&field.id, field.current_name(), self.operation.is_some())
            .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, cx| {
                let Some(view) = editor.upgrade() else {
                    return menu;
                };
                let Some(catalog) = &view.read(cx).catalog else {
                    return menu;
                };
                choices(menu, &editor, catalog, &field_id, model)
            });
        sheet::field(label.to_owned()).child(
            row()
                .min_w_0()
                .gap(px(6.))
                .when(
                    model && matches!(self.operation, Some(Operation::Resolving)),
                    |d| d.child(Spinner::new().small().color(cx.theme().muted_foreground)),
                )
                .child(popup),
        )
    }
}

fn dropdown(id: &str, label: &str, disabled: bool) -> Button {
    Button::new(format!("pick-{id}"))
        .label(label.to_owned())
        .small()
        .max_w(px(245.))
        .dropdown_caret(true)
        .disabled(disabled)
}

fn destination_item(
    label: String,
    destination: Option<Destination>,
    editor: &WeakEntity<Editor>,
) -> PopupMenuItem {
    let editor = editor.clone();
    PopupMenuItem::new(label).on_click(move |_, _, cx| {
        let _ = editor.update(cx, |editor, cx| {
            editor.destination = destination.clone();
            editor.error = None;
            cx.notify();
        });
    })
}

fn choices(
    mut menu: PopupMenu,
    editor: &WeakEntity<Editor>,
    catalog: &Catalog,
    id: &str,
    model: bool,
) -> PopupMenu {
    let Some(active) = catalog.selected() else {
        return menu;
    };
    menu = menu.scrollable(true).max_h(px(360.));
    for cap in &catalog.harnesses {
        let selected = active.harness.id == cap.harness.id;
        let field = if model {
            cap.model()
        } else if selected {
            cap.parameters().into_iter().find(|field| field.id == id)
        } else {
            None
        };
        let Some(field) = field else { continue };
        if model && catalog.harnesses.len() > 1 {
            menu = menu.label(cap.harness.name.clone());
        }
        for option in &field.options {
            let active = selected && option.value == field.current_value;
            let pick = Pick {
                harness: cap.harness.id.clone(),
                field: field.id.clone(),
                value: option.value.clone(),
            };
            let editor = editor.clone();
            menu = menu.item(
                PopupMenuItem::new(option.name.clone())
                    .checked(active)
                    .on_click(move |_, _, cx| {
                        if !active {
                            let _ = editor.update(cx, |editor, cx| editor.choose(pick.clone(), cx));
                        }
                    }),
            );
        }
    }
    menu
}
