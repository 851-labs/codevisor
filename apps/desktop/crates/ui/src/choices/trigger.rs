use gpui::{AccessibleAction, App, Interactivity, SharedString, Window, prelude::*};
use gpui_component::{Disableable, Selectable, button::Button};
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
