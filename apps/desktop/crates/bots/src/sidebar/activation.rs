use super::BotSidebar;
use gpui::{App, ClickEvent, Context, Window};
use gpui_component::WindowExt;

pub(super) type Guard = Box<dyn Fn(&App) -> bool>;

impl BotSidebar {
    pub fn set_activation_guard(&mut self, guard: impl Fn(&App) -> bool + 'static) {
        self.activation = Some(Box::new(guard));
    }

    pub(super) fn can_activate(&self, window: &mut Window, cx: &mut App) -> bool {
        self.search.is_none()
            && !window.has_active_prompt()
            && !window.has_active_dialog(cx)
            && self.activation.as_ref().is_none_or(|allowed| allowed(cx))
    }

    pub(super) fn listener<F>(
        cx: &Context<Self>,
        action: F,
    ) -> impl Fn(&ClickEvent, &mut Window, &mut App) + use<F>
    where
        F: Fn(&mut Self, &mut Window, &mut Context<Self>) + 'static,
    {
        let owner = cx.weak_entity();
        move |_, window, cx| {
            let _ = owner.update(cx, |sidebar, cx| {
                if sidebar.can_activate(window, cx) {
                    action(sidebar, window, cx);
                }
            });
        }
    }
}
