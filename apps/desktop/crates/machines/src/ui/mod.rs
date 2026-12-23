mod controls;
mod desktop;
mod editor;
mod machines;
mod sandboxes;

use crate::{
    MachineEvent, MachinesPane, Page,
    cloud::Consent,
    controller::Confirmation,
    editor::{Editor, Target},
    fields::Value,
    operation::Operation,
};
use desktop_ui::{column, icon, muted, row};
use gpui::{
    Anchor, AnyElement, App, Context, Div, FontWeight, SharedString, div, prelude::*, px, relative,
};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    menu::{ContextMenuExt, DropdownMenu, PopupMenu, PopupMenuItem},
    spinner::Spinner,
    switch::Switch,
};
use gpui_kit_assets::IconName;

pub(super) struct View<'a, 'b> {
    pub pane: &'a MachinesPane,
    pub cx: &'a Context<'b, MachinesPane>,
}

impl View<'_, '_> {
    pub(super) fn render(&self) -> impl IntoElement + use<> {
        let theme = self.cx.theme();
        column()
            .id("machines-settings")
            .track_focus(&self.pane.focus)
            .on_key_down(self.cx.listener(MachinesPane::key))
            .size_full()
            .overflow_hidden()
            .bg(theme.background)
            .text_color(theme.foreground)
            .text_size(px(13.))
            .line_height(px(18.))
            .child(self.toolbar())
            .child(self.content())
    }

    fn toolbar(&self) -> Div {
        let pane = self.pane;
        let title = self.title();
        let root = matches!(pane.page, Page::Main) && pane.confirmation.is_none();
        let refreshable = !matches!(pane.page, Page::Editor(_) | Page::Invite(_) | Page::Vendors);
        row()
            .px(px(14.))
            .gap(px(5.))
            .h(px(48.))
            .flex_none()
            .child(self.icon_button("back", IconName::ChevronLeft, "Back", MachinesPane::back))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .text_size(px(15.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(title),
            )
            .when_some(pane.write.as_ref(), |bar, work| {
                bar.child(Spinner::new().small())
                    .child(self.note(work.label))
            })
            .when(pane.read.is_some() && pane.loaded, |bar| {
                bar.child(Spinner::new().small())
            })
            .when(refreshable && pane.confirmation.is_none(), |bar| {
                bar.child(
                    self.icon_button(
                        "refresh",
                        IconName::RefreshCw,
                        "Refresh",
                        MachinesPane::refresh,
                    )
                    .disabled(pane.read.is_some() || pane.write.is_some()),
                )
            })
            .when(root, |bar| {
                if !pane.sandboxes {
                    return bar.child(self.machine_menu());
                }
                bar.when(!pane.data.enablement_required(), |bar| {
                    bar.child(
                        self.icon_button(
                            "new-provider",
                            IconName::Plus,
                            "Add Provider",
                            |pane, cx| pane.show(Page::Vendors, cx),
                        )
                        .disabled(
                            !pane.loaded
                                || pane.write.is_some()
                                || pane.data.catalog.vendors.providers.is_empty(),
                        ),
                    )
                })
            })
    }

    fn title(&self) -> String {
        let root = if self.pane.sandboxes {
            "Sandboxes"
        } else {
            "Machines"
        };
        match &self.pane.page {
            Page::Machine(id) => self.pane.data.machine(id).map(|m| m.name.clone()),
            Page::Sandbox { id, .. } => self.pane.data.sandbox(id).map(|s| s.name.clone()),
            Page::Roles => Some("Machine Roles".into()),
            Page::Editor(editor) if editor.editing_profile() => Some(editor.title.clone()),
            _ => None,
        }
        .unwrap_or_else(|| root.into())
    }

    fn content(&self) -> AnyElement {
        let pane = self.pane;
        if let Some(confirmation) = &pane.confirmation {
            return self.confirmation(confirmation).into_any_element();
        }
        match &pane.page {
            Page::Vendors => return self.vendors().into_any_element(),
            Page::Editor(editor) if editor.guide => return self.image_guide().into_any_element(),
            Page::Editor(editor) if !editor.editing_profile() => {
                return self.edit_sheet(editor).into_any_element();
            }
            Page::Invite(invite) => return self.invite(invite).into_any_element(),
            _ => {}
        }
        let mut content = self.stack();
        if pane.loaded && matches!(pane.page, Page::Main) {
            for warning in &pane.data.warnings {
                content = content.child(self.warning(warning.clone()));
            }
        }
        if let Some(error) = &pane.error {
            content = content.child(self.warning(error.clone()));
        } else if let Some(message) = &pane.message {
            content = content.child(self.note(message.clone()));
        }
        let body = match &pane.page {
            Page::Main if !pane.loaded && pane.read.is_some() => self.loading(),
            Page::Main if !pane.loaded => row().justify_center().child(self.button(
                "retry",
                "Try Again",
                MachinesPane::refresh,
            )),
            Page::Main if pane.sandboxes => self.sandboxes(),
            Page::Main => self.machines(),
            Page::Roles => self.roles(),
            Page::Machine(id) => self.machine_details(id),
            Page::Sandbox { id, expanded, log } => {
                self.sandbox_details(id, *expanded, log.as_ref())
            }
            Page::Editor(editor) => self.profile_page(editor),
            _ => unreachable!(),
        };
        column()
            .id("machine-settings-body")
            .track_scroll(&pane.scroll)
            .overflow_y_scroll()
            .flex_1()
            .min_h_0()
            .w_full()
            .items_center()
            .px(px(20.))
            .pt(px(6.))
            .pb(px(20.))
            .child(content.max_w(px(680.)).child(body))
            .into_any_element()
    }

    fn confirmation(&self, confirmation: &Confirmation) -> Div {
        let body = column()
            .gap(px(12.))
            .child(icon(IconName::TriangleAlert, 28.).text_color(self.cx.theme().warning))
            .child(div().child(confirmation.message.clone()));
        let actions = self
            .actions()
            .child(self.button("cancel", "Cancel", MachinesPane::back))
            .child(
                self.button("confirm", confirmation.accept, MachinesPane::confirm)
                    .map(|button| {
                        if confirmation.destructive {
                            button.danger()
                        } else {
                            button.primary()
                        }
                    }),
            );
        self.sheet(&confirmation.title, body, actions)
    }
}
