use std::rc::Rc;

use desktop_ui::{icon, row};
use gpui::{
    AccessibleAction, Anchor, App, Entity, Focusable, Interactivity, SharedString, StyleRefinement,
    Window, div, prelude::*, px, relative,
};
use gpui_component::{
    ActiveTheme, Disableable, Selectable, Sizable,
    button::{Button, ButtonCustomVariant, ButtonVariants},
    popover::Popover,
};
use gpui_kit_assets::IconName;

use super::{ModelPicker, PickerEvent, PickerKind};

#[derive(IntoElement)]
pub struct PickerTrigger(Button);

impl PickerTrigger {
    pub fn new(
        button: Button,
        value: impl Into<SharedString>,
        disabled: bool,
        press: impl Fn(&(), &mut Window, &mut App) + 'static,
    ) -> Self {
        Self(button.disabled(disabled))
            .aria_value(value)
            .when(!disabled, |trigger| {
                trigger.on_a11y_action(AccessibleAction::Click, move |_, window, cx| {
                    press(&(), window, cx);
                })
            })
    }
}

impl InteractiveElement for PickerTrigger {
    fn interactivity(&mut self) -> &mut Interactivity {
        self.0.interactivity()
    }
}

impl StatefulInteractiveElement for PickerTrigger {}

impl Selectable for PickerTrigger {
    fn selected(self, open: bool) -> Self {
        Self(self.0.open(open).aria_expanded(open))
    }

    fn is_selected(&self) -> bool {
        self.0.is_open()
    }
}

impl RenderOnce for PickerTrigger {
    fn render(self, _: &mut Window, _: &mut App) -> impl IntoElement {
        self.0
    }
}

pub enum PickerChip<'a> {
    Model(Option<(&'a str, &'a str)>),
    Parameters(&'a str),
    Mode(&'a str),
}

impl PickerChip<'_> {
    pub fn kind(&self) -> PickerKind {
        match self {
            Self::Model(_) => PickerKind::Models,
            Self::Parameters(_) => PickerKind::Parameters,
            Self::Mode(_) => PickerKind::Modes,
        }
    }

    pub fn popover(
        self,
        picker: Option<&Entity<ModelPicker>>,
        disabled: bool,
        cx: &App,
        change: impl Fn(&bool, &mut Window, &mut App) + 'static,
    ) -> Popover {
        let kind = self.kind();
        let (id, help, title) = match self {
            Self::Model(selection) => (
                "choose-model",
                "Choose model",
                selection.map_or("Select a model", |(_, title)| title),
            ),
            Self::Parameters(summary) => ("parameters", "Model parameters", summary),
            Self::Mode(title) => ("choose-mode", "Mode", title),
        };
        let picker = picker.filter(|picker| picker.read(cx).kind() == kind);
        let hover = cx.theme().foreground.opacity(0.06);
        let muted = cx.theme().muted_foreground;
        let label = row().min_w_0().gap(px(5.)).text_size(px(12.));
        let label = match self {
            Self::Model(Some((harness, _))) => label.child(
                row()
                    .flex_none()
                    .size(px(16.))
                    .justify_center()
                    .text_color(muted)
                    .child(crate::controls::harness(harness)),
            ),
            Self::Mode(_) => label.child(icon(IconName::SlidersHorizontal, 14.).text_color(muted)),
            _ => label.text_color(muted),
        };
        let label = label.when(kind != PickerKind::Modes, |row| {
            row.child(div().min_w_0().truncate().child(title.to_owned()))
        });
        let trigger = Button::new(id)
            .custom(ButtonCustomVariant::new(cx).hover(hover).active(hover))
            .small()
            .h(px(26.))
            .min_w_0()
            .max_w_full()
            .px(px(5.))
            .rounded(px(7.))
            .accessibility_id(id)
            .accessibility_label(help)
            .tooltip(format!("{help} · {title}"))
            .child(label);
        let change = Rc::new(change);
        let open = picker.is_some();
        let trigger = PickerTrigger::new(trigger, title.to_owned(), disabled, {
            let change = change.clone();
            let picker = picker.cloned();
            move |_, window, cx| {
                if let Some(picker) = &picker {
                    picker.update(cx, |_, cx| cx.emit(PickerEvent::Dismiss));
                } else {
                    change(&true, window, cx);
                }
            }
        });
        let max_width = if kind == PickerKind::Models {
            0.58
        } else {
            0.38
        };
        Popover::new((gpui::ElementId::from("model-picker"), id))
            .anchor(Anchor::BottomCenter)
            .arrow(true)
            .p_0()
            .rounded(px(14.))
            .trigger_style(
                StyleRefinement::default()
                    .mx(px(-5.))
                    .min_w_0()
                    .max_w(relative(max_width)),
            )
            .trigger(trigger)
            .open(open)
            .on_open_change(move |open, window, cx| change(open, window, cx))
            .when_some(picker, |popup, picker| {
                popup
                    .w(picker.read(cx).width)
                    .track_focus(&picker.focus_handle(cx))
                    .child(picker.clone())
            })
    }
}
