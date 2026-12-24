use super::{Change, Device, List, catalog::Creation};
use crate::ScreenPane;
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    input::{Input, InputEvent, InputState},
    menu::{ContextMenuExt, DropdownMenu, PopupMenu, PopupMenuItem},
    spinner::Spinner,
};
use gpui_kit_assets::IconName as Icon;

pub(super) struct Target {
    id: String,
    name: String,
    manager: bool,
}

pub(super) enum Sheet {
    Manager,
    Create {
        draft: Creation,
        field: Entity<InputState>,
    },
    Rename {
        target: Target,
        field: Entity<InputState>,
    },
    Delete(Target),
}

impl Sheet {
    pub fn field(&self) -> Option<&Entity<InputState>> {
        match self {
            Self::Rename { field, .. } | Self::Create { field, .. } => Some(field),
            _ => None,
        }
    }

    fn returns_to_manager(&self) -> bool {
        match self {
            Self::Manager => false,
            Self::Create { .. } => true,
            Self::Rename { target, .. } | Self::Delete(target) => target.manager,
        }
    }

    fn title(&self) -> String {
        match self {
            Self::Manager => "Simulators".into(),
            Self::Create { .. } => "New Simulator".into(),
            Self::Rename { .. } => "Rename Simulator".into(),
            Self::Delete(target) => format!("Delete {}?", target.name),
        }
    }

    fn can_submit(&self, list: &List, cx: &App) -> bool {
        match self {
            Self::Create { draft, .. } => draft.body(list, "").is_some(),
            Self::Rename { target, field } => {
                list.get(&target.id).is_some() && !field.read(cx).value().trim().is_empty()
            }
            Self::Delete(target) => list.get(&target.id).is_some(),
            Self::Manager => true,
        }
    }
}

impl ScreenPane {
    pub(super) fn manage(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.menu = None;
        self.sim.sheet = Some(Sheet::Manager);
        window.focus(&self.focus, cx);
        cx.notify();
    }

    pub(super) fn dismiss_sheet(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self
            .sim
            .sheet
            .take()
            .is_some_and(|s| s.returns_to_manager())
        {
            self.sim.sheet = Some(Sheet::Manager);
        }
        window.focus(&self.focus_handle(cx), cx);
        cx.notify();
    }

    fn name_editor(
        &self,
        placeholder: &str,
        value: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<InputState> {
        let field = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder(placeholder.to_owned())
                .default_value(value.to_owned())
        });
        cx.subscribe_in(&field, window, |p, field, event, w, cx| {
            if matches!(event, InputEvent::PressEnter { .. }) && !field.read(cx).is_composing() {
                p.submit_sheet(w, cx);
            }
            cx.notify();
        })
        .detach();
        field.update(cx, |f, cx| {
            f.focus(window, cx);
            f.select_all(window, cx);
        });
        field
    }

    fn new_device(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(list) = &self.sim.list else {
            return;
        };
        let draft = Creation::new(list, self.device());
        let field = self.name_editor(draft.kind_name(list).unwrap_or("Name"), "", w, cx);
        self.sim.sheet = Some(Sheet::Create { draft, field });
        cx.notify();
    }

    pub(super) fn edit_device(
        &mut self,
        id: &str,
        deleting: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(d) = self.sim.list.as_ref().and_then(|l| l.get(id)) else {
            return;
        };
        if self.sim.pending.contains_key(id) {
            return;
        }
        let target = Target {
            id: id.into(),
            name: d.name.clone(),
            manager: matches!(self.sim.sheet, Some(Sheet::Manager)),
        };
        self.menu = None;
        self.sim.sheet = Some(if deleting {
            w.focus(&self.focus, cx);
            Sheet::Delete(target)
        } else {
            let field = self.name_editor("Name", &target.name, w, cx);
            Sheet::Rename { target, field }
        });
        cx.notify();
    }

    fn submit_sheet(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(sheet), Some(list)) = (&self.sim.sheet, &self.sim.list) else {
            return;
        };
        if !sheet.can_submit(list, cx) {
            return;
        }
        match sheet {
            Sheet::Create { draft, field } => {
                let Some(body) = draft.body(list, &field.read(cx).value()) else {
                    return;
                };
                self.create_device(body, cx);
            }
            Sheet::Rename { target, field } => {
                let change = Change::Rename(field.read(cx).value().to_string());
                self.device_action(target.id.clone(), change, cx);
            }
            Sheet::Delete(target) => self.device_action(target.id.clone(), Change::Delete, cx),
            Sheet::Manager => {}
        }
        self.dismiss_sheet(window, cx);
    }

    pub(super) fn simulator_sheet(
        &self,
        sheet: &Sheet,
        list: &List,
        cx: &mut Context<Self>,
    ) -> Div {
        let manager = matches!(sheet, Sheet::Manager);
        let mut card = column()
            .w_full()
            .max_w(px(if manager { 520. } else { 416. }))
            .min_h_0()
            .gap_3()
            .p_4()
            .rounded_xl()
            .bg(cx.theme().popover)
            .border_1()
            .border_color(cx.theme().border)
            .shadow_lg()
            .occlude()
            .child(
                div()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_size(px(16.))
                    .child(sheet.title()),
            );
        if let Some(field) = sheet.field() {
            card = card.child(
                row()
                    .gap_2()
                    .child(div().w(px(90.)).child("Name"))
                    .child(Input::new(field)),
            );
        }
        let label = match sheet {
            Sheet::Manager => {
                card = card.child(self.device_list(list, cx));
                "Done"
            }
            Sheet::Create { draft, .. } => {
                card = card.child(creation_form(draft, list, cx));
                "Create"
            }
            Sheet::Rename { .. } => "Rename",
            Sheet::Delete(_) => {
                card = card.child(muted("Its apps and data are removed from the Mac.", cx));
                "Delete Simulator"
            }
        };
        let submit = Button::new("submit-simulator")
            .label(label)
            .when_else(
                matches!(sheet, Sheet::Delete(_)),
                |b| b.danger(),
                |b| b.primary(),
            )
            .disabled(!sheet.can_submit(list, cx))
            .on_click(cx.listener(|p, _, w, cx| p.submit_sheet(w, cx)));
        card = card.child(
            row()
                .justify_end()
                .gap_2()
                .flex_shrink_0()
                .when(!manager, |r| {
                    r.child(
                        Button::new("cancel-simulator")
                            .label("Cancel")
                            .on_click(cx.listener(|p, _, w, cx| p.dismiss_sheet(w, cx))),
                    )
                })
                .child(submit),
        );
        div()
            .absolute()
            .inset_0()
            .p_4()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .bg(rgba(0x00000038))
            .occlude()
            .child(card)
    }

    fn device_list(&self, list: &List, cx: &mut Context<Self>) -> Div {
        let mut rows = column()
            .min_h_0()
            .max_h(px(370.))
            .id("manager-list")
            .overflow_y_scroll()
            .p_1()
            .rounded_lg()
            .border_1()
            .border_color(cx.theme().border);
        if list.devices.is_empty() {
            rows = rows.child(muted("No Simulators", cx).p_4().text_center());
        }
        for d in &list.devices {
            rows = rows.child(self.manager_row(d, cx));
        }
        column().min_h_0().gap_2().child(rows).child(
            row().justify_end().child(
                Button::new("new-simulator")
                    .small()
                    .ghost()
                    .icon(Icon::Plus)
                    .label("New Simulator…")
                    .disabled(self.sim.creating)
                    .on_click(cx.listener(|p, _, w, cx| p.new_device(w, cx))),
            ),
        )
    }

    fn manager_row(&self, d: &Device, cx: &mut Context<Self>) -> AnyElement {
        let pending = self.sim.pending.get(&d.udid).map(Change::status);
        let line = row()
            .id(SharedString::from(d.udid.clone()))
            .flex_shrink_0()
            .h(px(48.))
            .px_2()
            .gap_2()
            .rounded_md()
            .child(icon(d.device_type.icon(), 18.))
            .child(
                column()
                    .min_w_0()
                    .flex_1()
                    .gap(px(2.))
                    .child(div().truncate().child(d.name.clone()))
                    .child(muted(d.description(pending), cx).truncate()),
            );
        if pending.is_some() {
            return line
                .opacity(0.55)
                .child(Spinner::new().small())
                .into_any_element();
        }
        let weak = cx.weak_entity();
        let id = d.udid.clone();
        let actions = move |menu: PopupMenu| {
            let item = |title: &'static str, delete: bool| {
                let id = id.clone();
                let weak = weak.clone();
                PopupMenuItem::new(title)
                    .icon(if delete { Icon::Trash } else { Icon::Pencil })
                    .on_click(move |_, w, cx| {
                        let _ = weak.update(cx, |p, cx| p.edit_device(&id, delete, w, cx));
                    })
            };
            menu.item(item("Rename…", false))
                .separator()
                .item(item("Delete…", true).danger())
        };
        let click = actions.clone();
        line.child(
            Button::new("device-actions")
                .small()
                .ghost()
                .icon(Icon::CircleEllipsis)
                .tooltip("Simulator Actions")
                .dropdown_menu(move |menu, _, _| click(menu)),
        )
        .context_menu(move |menu, _, _| actions(menu))
        .into_any_element()
    }
}

fn creation_form(draft: &Creation, list: &List, cx: &mut Context<ScreenPane>) -> Div {
    let kinds = list.device_types.clone();
    let current = draft.kind.clone();
    let weak = cx.weak_entity();
    let device = Button::new("simulator-model")
        .label(draft.kind_name(list).unwrap_or("Choose Device").to_owned())
        .dropdown_caret(true)
        .dropdown_menu(move |mut menu, _, _| {
            let mut last = None;
            for kind in &kinds {
                if last != Some(&kind.product_family) {
                    menu = menu.label(kind.product_family.clone());
                    last = Some(&kind.product_family);
                }
                let id = kind.identifier.clone();
                let weak = weak.clone();
                menu = menu.item(
                    PopupMenuItem::new(kind.name.clone())
                        .checked(id == current)
                        .on_click(move |_, w, cx| {
                            let _ = weak.update(cx, |p, cx| {
                                if let (Some(Sheet::Create { draft, field }), Some(list)) =
                                    (&mut p.sim.sheet, &p.sim.list)
                                {
                                    draft.set_kind(list, id.clone());
                                    let name = draft.kind_name(list).unwrap_or("Name").to_owned();
                                    field.update(cx, |f, cx| f.set_placeholder(name, w, cx));
                                    cx.notify();
                                }
                            });
                        }),
                );
            }
            menu.scrollable(true).max_h(px(360.))
        });
    let options: Vec<_> = list
        .compatible(&draft.kind)
        .map(|r| (r.identifier.clone(), r.name.clone()))
        .collect();
    let current = draft.runtime.clone();
    let name = options
        .iter()
        .find(|(id, _)| *id == current)
        .map(|(_, name)| name.clone())
        .unwrap_or_else(|| "None Available".into());
    let weak = cx.weak_entity();
    let version = Button::new("simulator-version")
        .label(name)
        .disabled(options.is_empty())
        .dropdown_caret(true)
        .dropdown_menu(move |mut menu, _, _| {
            for (id, name) in &options {
                let id = id.clone();
                let weak = weak.clone();
                menu = menu.item(
                    PopupMenuItem::new(name.clone())
                        .checked(id == current)
                        .on_click(move |_, _, cx| {
                            let _ = weak.update(cx, |p, cx| {
                                if let Some(Sheet::Create { draft, .. }) = &mut p.sim.sheet {
                                    draft.runtime = id.clone();
                                    cx.notify();
                                }
                            });
                        }),
                );
            }
            menu.scrollable(true).max_h(px(320.))
        });
    column()
        .gap_3()
        .child(row().justify_between().child("Device").child(device))
        .child(row().justify_between().child("OS Version").child(version))
}
