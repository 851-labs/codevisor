mod toggle;
pub use toggle::Toggle;

use gpui::{
    AccessibleAction, App, ClickEvent, Div, InteractiveElement, Stateful,
    StatefulInteractiveElement, Window,
};
use gpui::{
    ElementId, FocusHandle, IntoElement, RenderOnce, SharedString, StyleRefinement, Styled,
};
use gpui_component::{
    ActiveTheme, Disableable, IconNamed, Sizable,
    button::{Button, ButtonVariant, ButtonVariants},
};
use std::rc::Rc;

type Listener = Rc<dyn Fn(&ClickEvent, &mut Window, &mut App)>;

pub fn focus_ring(control: Stateful<Div>, cx: &App) -> Stateful<Div> {
    control.focus_visible(|s| s.opacity(1.).border_2().border_color(cx.theme().ring))
}

pub fn keyboard_button(control: Stateful<Div>, cx: &App) -> Stateful<Div> {
    focus_ring(control.tab_index(0), cx)
}

pub trait Activate {
    fn on_activate(self, handler: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static) -> Self;
}

impl Activate for Stateful<Div> {
    fn on_activate(self, handler: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static) -> Self {
        let action: Listener = Rc::new(handler);
        accessible(self, action.clone()).on_click(move |event, w, cx| action(event, w, cx))
    }
}

fn accessible<E: StatefulInteractiveElement>(element: E, action: Listener) -> E {
    element.on_a11y_action(AccessibleAction::Click, move |_, window, cx| {
        if !window.has_active_prompt() && !cx.has_active_drag() {
            action(&ClickEvent::default(), window, cx);
        }
    })
}

struct ButtonRoot(Button);

impl InteractiveElement for ButtonRoot {
    fn interactivity(&mut self) -> &mut gpui::Interactivity {
        self.0.interactivity()
    }
}

impl StatefulInteractiveElement for ButtonRoot {}

#[derive(IntoElement)]
pub struct ActionButton {
    button: Button,
    listener: Listener,
    disabled: bool,
    loading: bool,
}

impl ActionButton {
    pub fn new(
        id: impl Into<ElementId>,
        listener: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    ) -> Self {
        Self {
            button: Button::new(id).small(),
            listener: Rc::new(listener),
            disabled: false,
            loading: false,
        }
    }

    pub fn compact(mut self) -> Self {
        self.button = self.button.compact();
        self
    }

    pub fn label(mut self, title: impl Into<SharedString>) -> Self {
        self.button = self.button.label(title);
        self
    }

    pub fn accessibility_label(mut self, title: impl Into<SharedString>) -> Self {
        self.button = self.button.accessibility_label(title);
        self
    }

    pub fn tooltip(mut self, title: impl Into<SharedString>) -> Self {
        self.button = self.button.tooltip(title);
        self
    }

    pub fn icon(mut self, name: impl IconNamed) -> Self {
        self.button = self.button.icon(gpui_component::Icon::new(name));
        self
    }

    pub fn track_focus(mut self, focus: &FocusHandle) -> Self {
        self.button = self.button.track_focus(focus);
        self
    }

    pub fn loading(mut self, value: bool) -> Self {
        self.loading = value;
        self
    }

    fn into_parts(self) -> (Button, Option<Listener>) {
        let active = !self.disabled && !self.loading;
        let button = self.button.disabled(!active).loading(self.loading);
        (button, active.then_some(self.listener))
    }
}

impl gpui::ParentElement for ActionButton {
    fn extend(&mut self, children: impl IntoIterator<Item = gpui::AnyElement>) {
        self.button.extend(children);
    }
}

impl Styled for ActionButton {
    fn style(&mut self) -> &mut StyleRefinement {
        self.button.style()
    }
}

impl ButtonVariants for ActionButton {
    fn with_variant(mut self, variant: ButtonVariant) -> Self {
        self.button = self.button.with_variant(variant);
        self
    }
}

impl Disableable for ActionButton {
    fn disabled(mut self, value: bool) -> Self {
        self.disabled |= value;
        self
    }
}

impl RenderOnce for ActionButton {
    fn render(self, _: &mut Window, _: &mut App) -> impl IntoElement {
        let (button, action) = self.into_parts();
        let Some(action) = action else {
            return button;
        };
        accessible(ButtonRoot(button), action.clone())
            .0
            .on_click(move |event, w, cx| action(event, w, cx))
    }
}

#[cfg(test)]
mod tests {
    use super::{ActionButton, Disableable};

    fn button() -> ActionButton {
        ActionButton::new("details", |_, _, _| {
            panic!("binding must not invoke the action")
        })
        .label("Details")
    }

    #[test]
    fn a_disabled_action_has_no_listener_even_if_a_later_check_passes() {
        for (busy, invalid) in [(true, false), (false, true), (true, true)] {
            let (_, action) = button().disabled(busy).disabled(invalid).into_parts();
            assert!(action.is_none());
        }
        assert!(
            button()
                .disabled(false)
                .disabled(false)
                .into_parts()
                .1
                .is_some()
        );
    }

    #[test]
    fn loading_suppresses_the_listener_along_with_the_visual_action() {
        assert!(button().loading(true).into_parts().1.is_none());
        assert!(button().loading(false).into_parts().1.is_some());
        assert!(
            button()
                .disabled(true)
                .loading(false)
                .into_parts()
                .1
                .is_none()
        );
    }
}
