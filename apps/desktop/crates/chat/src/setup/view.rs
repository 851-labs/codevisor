use super::{Action, Destination, Sheet};
use crate::{ChatPane, controls, sheet, submission::Busy};
use desktop_ui::{column, icon, muted, row};
use gpui::{AnyElement, App, Context, Div, FontWeight, KeyDownEvent, Role, div, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

impl ChatPane {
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
                sheet::button("decline-setup", "Not Now", false, enabled, cx)
                    .flex_1()
                    .when(enabled, |s| {
                        s.on_click(cx.listener(|this, _, w, cx| this.decline_setup(w, cx)))
                    }),
            )
            .when(card.action.is_some(), |s| {
                let label = if web_store { "Add to Chrome" } else { "Set Up" };
                s.child(
                    sheet::button("start-setup", label, true, enabled, cx)
                        .flex_1()
                        .when(enabled, |s| {
                            s.on_click(cx.listener(|this, _, w, cx| this.start_setup(w, cx)))
                        }),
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
                self.permission_steps(*confirmed, enabled, cx),
                "Continue",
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
                            s.on_click(cx.listener(|this, _, _, cx| {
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
            .child(
                sheet::button("setup-cancel", "Not Now", false, enabled, cx).when(enabled, |s| {
                    s.on_click(cx.listener(|this, _, w, cx| this.decline_setup(w, cx)))
                }),
            )
            .child(controls::spacer())
            .when(!enabled, |s| s.child(controls::spinner()))
            .child(
                sheet::button("setup-continue", primary, true, ready && enabled, cx)
                    .when(ready && enabled, |s| {
                        s.on_click(cx.listener(|this, _, w, cx| this.setup_continue(w, cx)))
                    }),
            );
        Some(
            sheet::overlay(&flow.focus, symbol, title, form, actions, cx)
                .on_key_down(cx.listener(move |this, event: &KeyDownEvent, w, cx| {
                    match event.keystroke.key.as_str() {
                        "escape" if enabled => this.decline_setup(w, cx),
                        "enter" if enabled && ready => this.setup_continue(w, cx),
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
                s.on_click(cx.listener(|this, _, _, cx| this.open_chrome(Destination::Folder, cx)))
            })
            .into_any_element()
    }

    fn permission_steps(&self, confirmed: bool, enabled: bool, cx: &Context<Self>) -> Div {
        let allow = |id: &'static str, link: &'static str| {
            sheet::button(id, "Allow…", false, enabled, cx)
                .when(enabled, |s| s.on_click(move |_, _, cx| cx.open_url(link)))
        };
        let confirm = row()
            .id("confirm-accessibility")
            .role(Role::Button)
            .aria_label("Accessibility is enabled for Codevisor")
            .aria_selected(confirmed)
            .gap(px(8.))
            .py(px(12.))
            .child(icon(
                if confirmed {
                    IconName::CircleCheck
                } else {
                    IconName::Circle
                },
                14.,
            ))
            .child("I’ve enabled Accessibility for Codevisor")
            .when(enabled, |s| {
                s.cursor_pointer().on_click(cx.listener(|this, _, _, cx| {
                    if let Some(Sheet::Permissions { confirmed }) =
                        this.setup.as_mut().and_then(|flow| flow.sheet.as_mut())
                    {
                        *confirmed = !*confirmed;
                        cx.notify();
                    }
                }))
            });
        column()
            .child(step(
                IconName::Monitor,
                "Accessibility",
                Some("Reads on-screen text and controls"),
                allow(
                    "accessibility",
                    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
                ),
                cx,
            ))
            .child(divider(cx))
            .child(step(
                IconName::Eye,
                "Screen Recording",
                Some("Sees app windows"),
                allow(
                    "screen-recording",
                    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
                ),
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
