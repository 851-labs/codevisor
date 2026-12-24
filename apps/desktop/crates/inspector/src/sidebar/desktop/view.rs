use super::{DesktopAction, Inspector, Phase, TITLE};
use crate::widgets::{button, tool};
use desktop_ui::{column, icon, row};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, Sizable, spinner::Spinner, tooltip::Tooltip};
use gpui_kit_assets::IconName as I;

impl Inspector {
    pub(in crate::sidebar) fn desktop_card(&self, cx: &Context<Self>) -> Option<Div> {
        let target = self.desktop.target.as_ref()?;
        let name = &target.name;
        let phase = self.desktop.phase;
        let body = match phase {
            Phase::Unavailable => return None,
            Phase::Ready { .. } => self.desktop_picture(name, cx),
            _ => self.desktop_notice(phase, name, cx),
        };
        let accessory = matches!(phase, Phase::Ready { options: true } | Phase::Stopped)
            .then(|| self.desktop_options(cx));
        Some(self.card_with_accessory(TITLE, [body.into_any_element()], accessory, cx))
    }

    fn desktop_options(&self, cx: &Context<Self>) -> AnyElement {
        let event = self.desktop_event(DesktopAction::Setup);
        tool("desktop-options", I::Ellipsis, "Desktop options", cx)
            .h(px(16.))
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                if let Some(event) = &event
                    && this.desktop_event(event.action).as_ref() == Some(event)
                {
                    cx.emit(event.clone());
                }
            }))
            .into_any_element()
    }

    fn desktop_picture(&self, name: &str, cx: &Context<Self>) -> Div {
        let event = self.desktop_event(DesktopAction::Open);
        let preview = self.desktop.preview.clone();
        let live = preview.is_some();
        let open = row()
            .gap(px(5.))
            .rounded_full()
            .bg(cx.theme().background.opacity(0.92))
            .px(px(14.))
            .py(px(8.))
            .font_weight(FontWeight::SEMIBOLD)
            .child(icon(I::SquareArrowOutUpRight, 13.))
            .child("Open")
            .when(live, |s| {
                s.invisible()
                    .group_hover("desktop-picture", |s| s.visible())
            });
        let picture = column()
            .id("desktop-picture")
            .group("desktop-picture")
            .role(Role::Button)
            .aria_label("Open Desktop")
            .focusable()
            .tab_stop(true)
            .focus_visible(|s| s.bg(cx.theme().foreground.opacity(0.08)))
            .relative()
            .w_full()
            .aspect_ratio(16. / 10.)
            .items_center()
            .justify_center()
            .gap(px(8.))
            .cursor_pointer()
            .when_some(preview, |s, preview| {
                s.child(div().absolute().inset_0().child(preview))
            })
            .when(!live, |s| {
                s.child(icon(I::Monitor, 24.).text_color(cx.theme().muted_foreground))
                    .child(
                        div()
                            .max_w_full()
                            .px(px(12.))
                            .truncate()
                            .child(name.to_owned()),
                    )
            })
            .child(open)
            .tooltip(|win, cx| Tooltip::new("Open Desktop").build(win, cx))
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                if let Some(event) = &event
                    && this.desktop_event(event.action).as_ref() == Some(event)
                {
                    cx.emit(event.clone());
                }
            }));
        div().w_full().child(picture)
    }

    fn desktop_notice(&self, phase: Phase, name: &str, cx: &Context<Self>) -> Div {
        let notice = Notice::new(phase, name);
        let marker = match notice.glyph {
            Some(glyph) => icon(glyph, 21.).into_any_element(),
            None => Spinner::new().small().into_any_element(),
        };
        column()
            .w_full()
            .min_h(px(120.))
            .p(px(16.))
            .items_center()
            .justify_center()
            .text_center()
            .gap(px(8.))
            .text_color(cx.theme().muted_foreground)
            .child(marker)
            .child(notice.message)
            .when_some(notice.button, |s, title| {
                let target = self.desktop.target.clone();
                s.child(
                    button("desktop-setup", title, true, cx)
                        .text_color(cx.theme().foreground)
                        .focusable()
                        .tab_stop(true)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            if this.desktop_target() != target.as_ref()
                                || this.desktop.phase != phase
                            {
                                return;
                            }
                            if let Some(event) = this.desktop_event(DesktopAction::Setup) {
                                cx.emit(event);
                            } else {
                                this.desktop.hide();
                                this.load_desktop(cx);
                                cx.notify();
                            }
                        })),
                )
            })
    }
}

struct Notice {
    glyph: Option<I>,
    message: String,
    button: Option<&'static str>,
}

impl Notice {
    fn new(phase: Phase, name: &str) -> Self {
        let (glyph, message, button) = match phase {
            Phase::Checking => (None, format!("Checking {name}…"), None),
            Phase::Installing => (None, "Installing Xfce and TigerVNC…".into(), None),
            Phase::Starting(_) => (None, "Starting the desktop…".into(), None),
            Phase::Missing => (
                Some(I::Monitor),
                "No desktop on this machine yet.".into(),
                Some("Set Up a Desktop"),
            ),
            Phase::Outdated => (
                Some(I::Monitor),
                "This machine's desktop was set up for an older version of Codevisor.".into(),
                Some("Set Up Again"),
            ),
            Phase::Stopped => (
                Some(I::TriangleAlert),
                format!("The desktop on {name} isn't running."),
                Some("Try Again"),
            ),
            Phase::Administrator => (
                Some(I::Settings),
                format!("Setting up a desktop needs an administrator on {name}."),
                Some("Desktop Setup"),
            ),
            Phase::ManagedElsewhere => (
                Some(I::TriangleAlert),
                "Another Codevisor server manages this desktop. Check its setup there.".into(),
                None,
            ),
            Phase::UpdateNeeded => (
                Some(I::Download),
                format!("Update Codevisor on {name} to set up a desktop."),
                None,
            ),
            Phase::NotShared => (
                Some(I::TriangleAlert),
                format!("The desktop on {name} started, but it isn't shared with Codevisor yet."),
                Some("Try Again"),
            ),
            Phase::Failed => (
                Some(I::TriangleAlert),
                format!("Couldn't check the desktop on {name}."),
                Some("Try Again"),
            ),
            Phase::Ready { .. } | Phase::Unavailable => unreachable!(),
        };
        Self {
            glyph,
            message,
            button,
        }
    }
}
