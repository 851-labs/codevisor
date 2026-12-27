use crate::{BrowserPane, Controls, ToolbarHost, commands::Command};
use desktop_ui::{material, row};
use gpui::{
    AnyElement, App, Context, Div, Entity, IntoElement, RenderOnce, Window, prelude::*, px,
};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

const BUTTON: f32 = 28.;
const NAVIGATION: f32 = 2. * BUTTON;
const GAP: f32 = 6.;
const ADDRESS_PADDING: f32 = 6.;
const ADDRESS_BORDER: f32 = 1.;
const MIN_FIELD: f32 = 60.;
const PREFERRED_FIELD: f32 = 100.;
const MIN_ADDRESS: f32 = MIN_FIELD + ADDRESS_PADDING + 2. * ADDRESS_BORDER + BUTTON;
const MAX_ADDRESS: f32 = 720.;

pub struct FloatingControls {
    pub leading: AnyElement,
    pub address: AnyElement,
}

impl BrowserPane {
    pub fn floating_controls(
        view: &Entity<Self>,
        available_width: f32,
        cx: &App,
    ) -> Option<FloatingControls> {
        view.read(cx).floating_state()?;
        let width = address_width(available_width)?;
        let element = |slot| {
            FloatingSlot {
                view: view.clone(),
                slot,
            }
            .into_any_element()
        };
        Some(FloatingControls {
            leading: element(Slot::Navigation),
            address: element(Slot::Address(width)),
        })
    }

    fn floating_state(&self) -> Option<&Controls> {
        if self.toolbar_host != ToolbarHost::Floating || self.plugin.is_some() {
            return None;
        }
        self.controls.as_ref()
    }

    fn floating_navigation(&self, cx: &mut Context<Self>) -> Div {
        row()
            .relative()
            .flex_none()
            .w(px(NAVIGATION))
            .h(px(BUTTON))
            .child(material::toolbar_plate(cx.theme().background, cx).m(px(0.)))
            .child(self.back_button(cx).size(px(BUTTON)))
            .child(self.forward_button(cx).size(px(BUTTON)))
    }

    fn floating_address(&self, c: &Controls, width: f32, cx: &mut Context<Self>) -> Div {
        let tools = Options {
            downloads: !c.downloads.read(cx).is_empty(),
            pip: self.can_execute(Command::PictureInPicture),
            zoom: self.can_execute(Command::ZoomMenu),
            editing: c.editing,
        }
        .fit(width);
        let location = row()
            .flex_1()
            .min_w_0()
            .h(px(32.))
            .rounded_full()
            .border(px(ADDRESS_BORDER))
            .border_color(cx.theme().border)
            .bg(cx.theme().background)
            .when(c.editing, |d| d.border_color(cx.theme().ring))
            .when(!tools.link, |d| d.pl(px(ADDRESS_PADDING)))
            .when(tools.link, |d| {
                d.child(self.link_handle(cx).size(px(BUTTON)))
            })
            .child(Self::address_field(c))
            .when(tools.zoom, |d| {
                d.child(self.zoom_button(cx).size(px(BUTTON)))
            })
            .child(self.reload_button(cx).size(px(BUTTON)));

        Self::commands(row(), cx)
            .flex_none()
            .w(px(width))
            .h(px(32.))
            .gap(px(GAP))
            .child(location)
            .when(tools.viewport, |d| {
                d.child(self.viewport_button(c, cx).size(px(BUTTON)))
            })
            .when(tools.pip, |d| {
                d.child(self.pip_button(c, cx).size(px(BUTTON)))
            })
            .when(tools.downloads, |d| {
                d.child(self.downloads_button(c, cx).size(px(BUTTON)))
            })
            .when(tools.find, |d| {
                d.child(
                    self.tool("Find on page", IconName::Search, Command::Find, cx)
                        .size(px(BUTTON)),
                )
            })
    }
}

#[derive(IntoElement)]
struct FloatingSlot {
    view: Entity<BrowserPane>,
    slot: Slot,
}

enum Slot {
    Navigation,
    Address(f32),
}

impl RenderOnce for FloatingSlot {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        self.view.update(cx, |pane, cx| {
            let Some(controls) = pane.floating_state() else {
                return gpui::div();
            };
            match self.slot {
                Slot::Navigation => pane.floating_navigation(cx),
                Slot::Address(width) => pane.floating_address(controls, width, cx),
            }
        })
    }
}

fn address_width(available: f32) -> Option<f32> {
    let width = available - NAVIGATION;
    (width.is_finite() && width >= MIN_ADDRESS).then_some(width.min(MAX_ADDRESS))
}

#[derive(Default)]
struct Options {
    downloads: bool,
    pip: bool,
    zoom: bool,
    editing: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
struct Tools {
    downloads: bool,
    pip: bool,
    zoom: bool,
    link: bool,
    viewport: bool,
    find: bool,
}

impl Options {
    fn fit(self, width: f32) -> Tools {
        let mut remaining = width - MIN_ADDRESS;
        let mut reserve = |cost: f32| {
            if remaining < cost {
                return false;
            }
            remaining -= cost;
            true
        };
        let downloads = self.downloads && reserve(BUTTON + GAP);
        let pip = self.pip && reserve(BUTTON + GAP);
        let zoom = self.zoom && reserve(BUTTON);
        let roomy = reserve(PREFERRED_FIELD - MIN_FIELD);
        let link = roomy && reserve(BUTTON - ADDRESS_PADDING) && !self.editing;
        let viewport = roomy && reserve(BUTTON + GAP);
        let find = roomy && reserve(BUTTON + GAP);
        Tools {
            downloads,
            pip,
            zoom,
            link,
            viewport,
            find,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Options, Tools, address_width};

    #[test]
    fn card_width_leaves_room_for_header_spacing_drag_and_actions() {
        let reserved = 6. + 6. + 6. + 28. + 6. + 32. + 6. + 32. + 6.;
        for (card, address) in [
            (279.5, None),
            (280., Some(96.)),
            (420., Some(236.)),
            (420.5, Some(236.5)),
            (1200., Some(720.)),
        ] {
            assert_eq!(address_width(card - reserved), address, "{card}");
        }
        for width in [f32::NAN, f32::INFINITY, -1.] {
            assert_eq!(address_width(width), None);
        }
    }

    #[test]
    fn optional_actions_yield_to_navigation_address_and_reload_on_narrow_cards() {
        let busy = || Options {
            downloads: true,
            pip: true,
            zoom: true,
            editing: false,
        };
        let compact = Tools {
            downloads: true,
            pip: true,
            zoom: true,
            ..Tools::default()
        };
        assert_eq!(busy().fit(96.), Tools::default());
        assert_eq!(busy().fit(123.5), Tools::default());
        assert_eq!(
            busy().fit(129.5),
            Tools {
                zoom: true,
                ..Tools::default()
            }
        );
        assert_eq!(
            busy().fit(130.),
            Tools {
                downloads: true,
                ..Tools::default()
            }
        );
        assert_eq!(busy().fit(236.), compact);
        assert_eq!(
            busy().fit(720.),
            Tools {
                link: true,
                viewport: true,
                find: true,
                ..compact
            }
        );
    }

    #[test]
    fn editing_gives_link_space_to_the_field_without_moving_other_buttons() {
        for (width, viewport, find) in [
            (191.5, false, false),
            (192., true, false),
            (225.5, true, false),
            (236., true, true),
        ] {
            for editing in [false, true] {
                let options = Options {
                    editing,
                    ..Options::default()
                };
                assert_eq!(
                    options.fit(width),
                    Tools {
                        link: !editing,
                        viewport,
                        find,
                        ..Tools::default()
                    },
                    "{width}, editing={editing}"
                );
            }
        }
    }
}
