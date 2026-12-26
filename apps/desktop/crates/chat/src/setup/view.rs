use super::{Action, Destination, Sheet};
use crate::{ChatPane, controls, sheet, submission::Busy};
use desktop_ui::{
    ActionButton, Activate, column, icon, muted,
    permissions::{ACCESSIBILITY, PermissionLink, SCREEN_RECORDING},
    row,
};
use gpui::{AnyElement, App, Context, Div, FontWeight, KeyDownEvent, Window, div, prelude::*, px};
use gpui_component::{ActiveTheme, Disableable, button::ButtonVariants, checkbox::Checkbox};
use gpui_kit_assets::IconName;

impl ChatPane {
    fn setup_button(
        &self,
        id: &'static str,
        label: &'static str,
        enabled: bool,
        action: fn(&mut Self, &mut Window, &mut Context<Self>),
        cx: &Context<Self>,
    ) -> ActionButton {
        let focus = self.setup.as_ref().map(|flow| flow.focus.clone());
        ActionButton::new(
            id,
            cx.listener(move |pane, _, window, cx| {
                if pane.setup.as_ref().is_some_and(|flow| {
                    Some(&flow.focus) == focus.as_ref() && flow.opening.is_none()
                }) && pane.busy.is_none()
                {
                    action(pane, window, cx);
                }
            }),
        )
        .label(label)
        .disabled(!enabled)
    }

    pub(crate) fn setup_card(&self, cx: &Context<Self>) -> Option<AnyElement> {
        let flow = self.setup.as_ref()?;
        let card = flow.mode.card(&flow.machine);
        let enabled = self.busy.is_none() && flow.opening.is_none();
        let web_store = card.action == Some(Action::WebStore);
        let caption = column()
            .flex_1()
            .min_w_0()
            .gap(px(3.))
            .child(div().font_weight(FontWeight::SEMIBOLD).child(card.title))
            .child(muted(card.detail, cx));
        let header = row()
            .gap(px(12.))
            .when(web_store, |s| s.child(icon(IconName::Puzzle, 40.)))
            .child(caption);
        let actions = row()
            .gap(px(8.))
            .child(
                self.setup_button("decline-setup", "Not Now", enabled, Self::decline_setup, cx)
                    .flex_1(),
            )
            .when(card.action.is_some(), |s| {
                let label = match card.action {
                    Some(Action::WebStore) => "Add to Chrome",
                    Some(Action::CheckHost) => "Retry",
                    _ => "Set Up",
                };
                s.child(
                    self.setup_button("start-setup", label, enabled, Self::start_setup, cx)
                        .primary()
                        .flex_1(),
                )
            })
            .when(
                flow.opening.is_some() || self.busy == Some(Busy::Answer),
                |s| s.child(controls::spinner()),
            );
        Some(
            column()
                .id("setup-card")
                .aria_label(card.title)
                .gap(px(12.))
                .child(header)
                .when_some(flow.error.clone(), |s, error| s.child(muted(error, cx)))
                .child(actions)
                .into_any_element(),
        )
    }

    pub(crate) fn setup_sheet(&self, cx: &Context<Self>) -> Option<AnyElement> {
        let flow = self.setup.as_ref()?;
        let enabled = self.busy.is_none() && flow.opening.is_none();
        let (symbol, title, steps, primary, ready) = match flow.sheet.as_ref()? {
            Sheet::Permissions { confirmed } => (
                IconName::Monitor,
                "Allow Computer Use",
                self.permission_steps(&flow.machine, *confirmed, enabled, cx),
                "Retry Action",
                *confirmed,
            ),
            Sheet::Extensions {
                opened,
                archive,
                loading,
            } => {
                let connected = flow.mode.connected();
                let page = if *opened || connected {
                    granted("Opened", cx).into_any_element()
                } else {
                    sheet::button("extensions", "Open…", false, enabled, cx)
                        .when(enabled, |s| {
                            s.on_activate(cx.listener(|this, _, _, cx| {
                                this.open_chrome(Destination::Extensions, cx)
                            }))
                        })
                        .into_any_element()
                };
                let file = if connected {
                    granted("Connected", cx).into_any_element()
                } else if let Some(archive) = archive {
                    archive.chip(cx).into_any_element()
                } else if loading.is_some() {
                    controls::spinner().into_any_element()
                } else {
                    self.folder_button(enabled, cx)
                };
                let steps = column()
                    .child(step(
                        IconName::Globe,
                        "Open Chrome’s Extensions page",
                        None,
                        page,
                        cx,
                    ))
                    .child(divider(cx))
                    .child(step(
                        IconName::Puzzle,
                        "Drag the extension into Chrome",
                        None,
                        file,
                        cx,
                    ))
                    .when(
                        archive.is_some() && !connected && !cfg!(target_os = "macos"),
                        |s| s.child(row().justify_end().child(self.folder_button(enabled, cx))),
                    );
                (IconName::Puzzle, "Connect Chrome", steps, "Done", connected)
            }
        };
        let form = column()
            .gap(px(10.))
            .child(
                div()
                    .rounded(px(12.))
                    .bg(cx.theme().foreground.opacity(0.05))
                    .px(px(12.))
                    .child(steps),
            )
            .when_some(flow.error.clone(), |s, error| s.child(muted(error, cx)));
        let actions = row()
            .gap(px(8.))
            .child(self.setup_button("setup-cancel", "Not Now", enabled, Self::decline_setup, cx))
            .child(controls::spacer())
            .when(!enabled, |s| s.child(controls::spinner()))
            .child(
                self.setup_button(
                    "setup-continue",
                    primary,
                    ready && enabled,
                    Self::setup_continue,
                    cx,
                )
                .primary(),
            );
        let focus = flow.focus.clone();
        Some(
            sheet::overlay(&flow.focus, symbol, title, form, actions, cx)
                .on_key_down(cx.listener(move |this, event: &KeyDownEvent, w, cx| {
                    if w.default_prevented()
                        || this.setup.as_ref().is_none_or(|flow| flow.focus != focus)
                    {
                        return;
                    }
                    match event.keystroke.key.as_str() {
                        "escape" if enabled => this.decline_setup(w, cx),
                        "enter" if enabled && ready && focus.is_focused(w) => {
                            this.setup_continue(w, cx)
                        }
                        _ => return,
                    }
                    w.prevent_default();
                    cx.stop_propagation();
                }))
                .into_any_element(),
        )
    }

    fn folder_button(&self, enabled: bool, cx: &Context<Self>) -> AnyElement {
        sheet::button("extension-folder", "Show Folder", false, enabled, cx)
            .when(enabled, |s| {
                s.on_activate(
                    cx.listener(|this, _, _, cx| this.open_chrome(Destination::Folder, cx)),
                )
            })
            .into_any_element()
    }

    fn permission_steps(
        &self,
        machine: &str,
        confirmed: bool,
        enabled: bool,
        cx: &Context<Self>,
    ) -> Div {
        let settings = |link: PermissionLink| {
            ActionButton::new(link.title, move |_, _, cx| link.open(cx))
                .label("Open Settings…")
                .accessibility_label(format!("Open {} settings", link.title))
                .disabled(!enabled)
        };
        let focus = self.setup.as_ref().map(|flow| flow.focus.clone());
        let confirm = div().py(px(12.)).child(
            Checkbox::new("confirm-accessibility")
                .label("I’ve enabled Accessibility for Codevisor on this Mac")
                .checked(confirmed)
                .disabled(!enabled)
                .on_change(cx.listener(move |this, checked: &bool, _, cx| {
                    if let Some(flow) = &mut this.setup
                        && Some(&flow.focus) == focus.as_ref()
                        && flow.opening.is_none()
                        && this.busy.is_none()
                        && let Some(Sheet::Permissions { confirmed }) = &mut flow.sheet
                    {
                        *confirmed = *checked;
                        cx.notify();
                    }
                })),
        );
        let instruction = format!(
            "On {machine}, grant access to the Codevisor app running this chat. Retry Action asks that app to try the original action once."
        );
        column()
            .child(div().py(px(12.)).child(instruction))
            .child(divider(cx))
            .child(step(
                IconName::Monitor,
                ACCESSIBILITY.title,
                Some("Required to read and interact with controls"),
                settings(ACCESSIBILITY),
                cx,
            ))
            .child(divider(cx))
            .child(step(
                IconName::Eye,
                SCREEN_RECORDING.title,
                Some("Needed to see app windows. Restart the host app after granting access."),
                settings(SCREEN_RECORDING),
                cx,
            ))
            .child(divider(cx))
            .child(confirm)
    }
}

fn step(
    symbol: IconName,
    title: &'static str,
    detail: Option<&'static str>,
    action: impl IntoElement,
    cx: &App,
) -> Div {
    row()
        .gap(px(10.))
        .py(px(12.))
        .child(icon(symbol, 18.))
        .child(
            column()
                .flex_1()
                .min_w_0()
                .gap(px(2.))
                .child(title)
                .when_some(detail, |s, text| {
                    s.child(muted(text, cx).text_size(px(12.)))
                }),
        )
        .child(action)
}

fn granted(label: &'static str, cx: &App) -> Div {
    row()
        .gap(px(4.))
        .text_color(cx.theme().success)
        .child(icon(IconName::Check, 14.))
        .child(label)
}

fn divider(cx: &App) -> Div {
    div().h(px(1.)).bg(cx.theme().border)
}
