use super::{Editor, Operation};
use crate::{
    models::{Catalog, Field, Pick},
    search::SearchMenu,
    sheet,
};
use desktop_ui::{Spinner, material, muted, row, system_icon};
use gpui::{Anchor, Context, Div, FontWeight, WeakEntity, prelude::*, px};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    input::Input,
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName;

impl Editor {
    pub(super) fn identity(&self, cx: &Context<Self>) -> Div {
        let input = Input::new(&self.name)
            .aria_label("Bot name")
            .large()
            .h(px(30.))
            .text_right()
            .p_0()
            .text_size(px(13.))
            .appearance(false)
            .disabled(matches!(
                self.operation,
                Some(Operation::Saving | Operation::Sandbox(_))
            ));
        sheet::card(cx)
            .child(sheet::field("Name").child(input.flex_1().min_w_0()))
            .child(sheet::field_divider(cx))
            .child(sheet::field("Machine").child(self.machine_picker(cx)))
            .when_some(self.sandbox_notice(), |card, notice| {
                card.child(self.sandbox_status(notice, cx))
            })
    }

    fn sandbox_status(&self, notice: String, cx: &Context<Self>) -> Div {
        let checking = self.profiles.loading.is_some();
        let refresh = !checking && (self.profiles.error.is_some() || !self.profiles.can_save());
        row()
            .w_full()
            .gap(px(6.))
            .pb(px(6.))
            .when(self.sandbox_starting() || checking, |row| {
                row.child(Spinner::new().small())
            })
            .child(muted(notice, cx).flex_1().text_size(px(12.)))
            .when(refresh, |row| {
                row.child(
                    Button::new("refresh-sandboxes")
                        .small()
                        .ghost()
                        .label("Refresh")
                        .disabled(self.operation.is_some())
                        .on_click(cx.listener(|editor, _, _, cx| editor.load_profiles(cx))),
                )
            })
    }

    fn sandbox_notice(&self) -> Option<String> {
        if let Some(Operation::Sandbox(phase)) = &self.operation {
            return phase.notice().map(str::to_owned);
        }
        if self.profiles.loading.is_some() {
            return Some("Checking sandbox availability…".into());
        }
        if let Some(error) = &self.profiles.error {
            return Some(format!("Couldn’t load sandbox profiles. {error}"));
        }
        let profile = self.profiles.selected.as_ref()?;
        Some(
            profile
                .unavailable
                .clone()
                .unwrap_or_else(|| format!("This bot will run in a new {}.", profile.machine_noun)),
        )
    }

    fn machine_picker(&self, cx: &Context<Self>) -> Div {
        if self.setup.is_some() {
            return row().child(Spinner::new().small());
        }
        if self.machine.is_none()
            || self.target.edited().is_some()
            || self.fleet_loading.is_some()
            || self.fleet_error.is_some()
        {
            return row()
                .gap(px(6.))
                .min_w_0()
                .child(muted(self.machine_name().to_owned(), cx).truncate())
                .when(self.fleet_loading.is_some(), |d| {
                    d.child(Spinner::new().small())
                })
                .when_some(self.fleet_error.clone(), |d, error| {
                    d.child(
                        Button::new("retry-machines")
                            .ghost()
                            .small()
                            .label("Retry Machines")
                            .tooltip(error)
                            .disabled(self.operation.is_some())
                            .on_click(cx.listener(|editor, _, _, cx| editor.load_destinations(cx))),
                    )
                });
        }
        let symbol = if self.profiles.selected.is_some() {
            desktop_icons::Symbol::System("shippingbox", IconName::Box)
        } else {
            let name = match &self.destination {
                Some(peer) => peer.icon.as_deref(),
                None => self.machine.as_ref().and_then(|machine| machine.icon()),
            };
            desktop_icons::machine(name)
        };
        let trigger = material::picker_button("pick-machine", cx)
            .disabled(self.operation.is_some())
            .px(px(2.))
            .max_w(px(260.))
            .child(
                row()
                    .min_w_0()
                    .gap(px(6.))
                    .text_size(px(13.))
                    .child(symbol.view(15, cx.theme().foreground))
                    .child(
                        gpui::div()
                            .min_w_0()
                            .truncate()
                            .child(self.machine_name().to_owned()),
                    ),
            )
            .accessibility_label(format!("Machine, {}", self.machine_name()));
        row().child(
            SearchMenu::popup("bot-machine", trigger, self.machine_menu.as_ref(), cx)
                .on_open_change(cx.listener(|editor, open, window, cx| {
                    if *open {
                        editor.pick_machine(window, cx);
                    } else {
                        editor.machine_menu = None;
                        cx.notify();
                    }
                })),
        )
    }

    pub(super) fn model_section(&self, cx: &Context<Self>) -> Div {
        let group = sheet::section("Model");
        let Some(active) = self.catalog.as_ref().and_then(Catalog::selected) else {
            let content = if self.setup.is_some() || self.models.is_some() {
                row()
                    .min_h(px(38.))
                    .justify_between()
                    .child(muted("Loading Models…", cx))
                    .child(Spinner::new().small())
            } else {
                let message = if self.catalog.is_none() {
                    "Couldn’t load models."
                } else {
                    "No signed-in harnesses on this machine."
                };
                row()
                    .min_h(px(38.))
                    .justify_between()
                    .child(muted(message, cx))
                    .child(
                        Button::new("reload-models")
                            .ghost()
                            .small()
                            .label("Retry")
                            .disabled(self.operation.is_some())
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
            fields = fields
                .child(sheet::field_divider(cx))
                .child(self.model_field(&field.name, field, false, cx));
        }
        group.child(fields).when_some(
            self.destination
                .as_ref()
                .filter(|_| self.peer_client().is_none()),
            |group, to| {
                let source = self
                    .machine
                    .as_ref()
                    .map_or("the source machine", |m| m.name());
                group.child(
                    muted(
                        format!(
                            "Showing models from {source}. {} must support the selected model.",
                            to.label()
                        ),
                        cx,
                    )
                    .text_size(px(12.)),
                )
            },
        )
    }

    fn model_field(&self, label: &str, field: &Field, model: bool, cx: &Context<Self>) -> Div {
        let editor = cx.weak_entity();
        let field_id = field.id.clone();
        let pending = match &self.operation {
            Some(Operation::Resolving { model: Some(name) }) if model => Some(name.as_str()),
            _ => None,
        };
        let value = pending.unwrap_or_else(|| field.current_name());
        let popup = dropdown(&field.id, value, self.operation.is_some(), cx)
            .accessibility_label(format!("{label}, {value}"))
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
                .when(pending.is_some(), |d| {
                    d.child(Spinner::new().small().color(cx.theme().muted_foreground))
                })
                .child(popup),
        )
    }
}

fn dropdown(id: &str, label: &str, disabled: bool, cx: &gpui::App) -> Button {
    material::picker_button(format!("pick-{id}"), cx)
        .max_w(px(260.))
        .px(px(3.))
        .disabled(disabled)
        .child(
            row()
                .min_w_0()
                .text_size(px(13.))
                .gap(px(12.))
                .child(gpui::div().min_w_0().truncate().child(label.to_owned()))
                .child(
                    row()
                        .flex_none()
                        .size(px(20.))
                        .justify_center()
                        .rounded_full()
                        .bg(material::label(cx).opacity(0.08))
                        .child(
                            system_icon("chevron.up.chevron.down", IconName::ChevronsUpDown, 10)
                                .weight(FontWeight::BOLD)
                                .color(cx.theme().foreground),
                        ),
                ),
        )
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
