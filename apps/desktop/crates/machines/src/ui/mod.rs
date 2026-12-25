mod controls;
mod desktop;
mod editor;
mod enrollment;
mod machines;
mod roles;
mod sandbox_details;
mod sandboxes;

use crate::{
    MachineEvent, MachinesPane, Page,
    cloud::Consent,
    controller::Confirmation,
    editor::{Editor, Target},
    fields::Value,
    operation::Operation,
};
use desktop_ui::{ActionButton, Activate, column, icon, muted, row};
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
            .tab_group()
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
        let refreshable = !matches!(
            pane.page,
            Page::Editor(_) | Page::Invite(_) | Page::Vendors | Page::KeyReview(_)
        );
        row()
            .px(px(14.))
            .gap(px(5.))
            .h(px(48.))
            .flex_none()
            .child(
                self.icon_button("back", IconName::ChevronLeft, "Back", MachinesPane::back)
                    .disabled(
                        (root && pane.history.is_some_and(|(can_back, _)| !can_back))
                            || pane
                                .write
                                .as_ref()
                                .is_some_and(|work| work.stop_message().is_none()),
                    ),
            )
            .when_some(pane.history.filter(|_| root), |bar, (_, forward)| {
                bar.child(
                    self.icon_button("forward", IconName::ChevronRight, "Forward", |_, cx| {
                        cx.emit(MachineEvent::Forward)
                    })
                    .disabled(!forward || pane.write.is_some()),
                )
            })
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .text_size(px(15.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(title),
            )
            .when_some(
                pane.write.as_ref().filter(|_| pane.installing().is_none()),
                |bar, work| {
                    bar.child(Spinner::new().small())
                        .child(
                            self.note(work.label)
                                .id("operation-status")
                                .role(gpui::Role::Status),
                        )
                        .when(work.stop_message().is_some(), |bar| {
                            bar.child(
                                self.button("stop-setup", "Stop Waiting", MachinesPane::back)
                                    .disabled(false),
                            )
                        })
                },
            )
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
            .when(pane.history.is_some(), |bar| {
                bar.child(self.icon_button(
                    "close",
                    IconName::X,
                    if pane.editing() { "Cancel" } else { "Close" },
                    |pane, cx| {
                        if pane.editing() {
                            pane.back(cx);
                        } else {
                            cx.emit(MachineEvent::Close);
                        }
                    },
                ))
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
        if let Some(installation) = pane.installing() {
            return self.installing(installation).into_any_element();
        }
        match &pane.page {
            Page::KeyReview(device_id) => return self.key_review(device_id).into_any_element(),
            Page::Added(added) => return self.added(added).into_any_element(),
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
        if let Some(error) = pane.error.as_ref().or(pane.read_error.as_ref()) {
            content = content.child(
                self.warning(error.clone())
                    .id("machines-error")
                    .role(gpui::Role::Alert),
            );
        } else if let Some(message) = &pane.message {
            content = content.child(
                self.note(message.clone())
                    .id("machines-feedback")
                    .role(gpui::Role::Status),
            );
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
            .child(
                self.button("cancel", "Cancel", MachinesPane::back)
                    .track_focus(&self.pane.cancel_focus),
            )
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

fn safe_line(raw: &str) -> String {
    let line: String = raw
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .collect();
    let lower = line.to_ascii_lowercase();
    const SENSITIVE: &[&str] = &[
        "bearer",
        "authorization",
        "password",
        "api_key",
        "api-key",
        "apikey",
        "token",
        "invite",
        "secret",
        "private key",
        "cookie:",
        "signature=",
        "access_key",
        "cvi1.",
    ];
    if SENSITIVE.iter().any(|s| lower.contains(s))
        || (lower.contains("://") && lower.contains(['@', '?', '#']))
    {
        return "[redacted]".into();
    }
    line.chars().take(500).collect()
}

#[test]
fn setup_and_sandbox_diagnostics_are_filtered_as_displayed() {
    assert_eq!(safe_line("Ready\n\u{202e}"), "Ready");
    assert_eq!(safe_line("Tok\u{202e}en=mock"), "[redacted]");
    assert_eq!(safe_line("cv\ti1.mock"), "[redacted]");
    assert_eq!(safe_line("https://mock.invalid/?id=x"), "[redacted]");
    assert_eq!(safe_line(&"🏁".repeat(510)).chars().count(), 500);
}
