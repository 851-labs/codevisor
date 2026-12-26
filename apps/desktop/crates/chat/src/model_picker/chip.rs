use std::rc::Rc;

use desktop_ui::{choices::PickerTrigger, icon, material, row};
use gpui::{
    Anchor, App, Entity, Focusable, StyleRefinement, Window, div, prelude::*, px, relative,
};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonCustomVariant, ButtonVariants},
    popover::Popover,
};
use gpui_kit_assets::IconName;

use super::{ModelPicker, PickerEvent, PickerKind};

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
        let muted = material::secondary(cx);
        let label = material::control(cx).gap(px(6.));
        let label = match self {
            Self::Model(Some((harness, _))) => label.child(
                row()
                    .flex_none()
                    .size(px(16.))
                    .justify_end()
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
            .when(kind == PickerKind::Parameters, |button| button.pl(px(7.)))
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
